import { randomBytes } from "node:crypto";
import { isAddressEqual, bytesToHex, type Address, type Hex } from "viem";
import { legacyJobsAddress, legacyJobsAbi } from "@/config/abis/legacyJobs";
import { usdcAddress } from "@/config/contracts";
import { ESCROW_STATUS, parseAgentId, policyEscrowAddress } from "@/lib/jobEscrow";
import { readChainScoutAccount } from "@/lib/chainscout/account";
import { redisCommand } from "@/lib/redis";
import { consumeRateLimit } from "@/lib/rateLimit";
import { readInbox, inboxKey, storeEnvelope, loadEnvelope, challengeKey, type DeliveryJob } from "@/lib/deliveryStore";
import { challengeContext, isSigned, normalizeEnvelope, receiptFor, receiptPattern, sealPart, uploadMessage, verifiedKey } from "../../../../public/zenthra-delivery.mjs";
import { getMarketContext, jobApiError, jobApiResponse, jobApiWallet, readJobApiBody, readJobApiJob } from "../jobs/_server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export { postOptions as OPTIONS } from "../jobs/_server";

async function lookup(escrow: Address, id: bigint) {
  const legacy = isAddressEqual(escrow, legacyJobsAddress);
  const context = await getMarketContext(Boolean(policyEscrowAddress && isAddressEqual(escrow, policyEscrowAddress)));
  const { contract, client } = context;
  if (!legacy && !isAddressEqual(contract.address, escrow)) jobApiError(400, "invalid_market", "Unknown escrow.");
  const { number: blockNumber, timestamp } = await client.getBlock({ blockTag: "latest" });
  if (legacy) {
    const board = { address: legacyJobsAddress, abi: legacyJobsAbi, blockNumber } as const;
    const [count, token, timeout] = await Promise.all([
      client.readContract({ ...board, functionName: "jobCount" }),
      client.readContract({ ...board, functionName: "usdc" }),
      client.readContract({ ...board, functionName: "INPROGRESS_TIMEOUT" }),
    ]);
    if (id >= count || !isAddressEqual(token, usdcAddress)) jobApiError(404, "job_not_found", "Job unavailable.");
    const item = await client.readContract({ ...board, functionName: "getJob", args: [id] });
    return { job: { escrow, id, poster: item.poster, agent: item.acceptedBidder, agentId: BigInt(0) },
      status: item.status, receipt: item.deliverable, timestamp, due: item.acceptedAt + timeout, client, blockNumber };
  }
  if (id === BigInt(0)) jobApiError(400, "invalid_job_id", "Enter a valid job number.");
  const item = await readJobApiJob(context, id, blockNumber);
  const [due] = await client.readContract({ ...contract, functionName: "getJobTiming", args: [id], blockNumber });
  const job: DeliveryJob = { escrow, id, poster: item.poster, agent: item.agent, agentId: item.agentId };
  return { job, status: item.status, receipt: item.deliverable, timestamp, due, client, blockNumber };
}

export function POST(request: Request) {
  return jobApiResponse(request, async () => {
    const body = await readJobApiBody(request);
    const { action } = body;
    if (action === "key" || action === "enroll") {
      const wallet = jobApiWallet(body.wallet);
      if (action === "enroll") {
        const record = { key: body.key, signature: body.signature };
        await verifiedKey(wallet, record).catch(() => jobApiError(401, "bad_authorization", "Sign your own public key."));
        await redisCommand(["SET", inboxKey(wallet), JSON.stringify(record), "NX"]);
        const current = await readInbox(redisCommand, wallet);
        if (!current || current.key !== record.key) jobApiError(409, "key_conflict", "This wallet already has a different key.");
        return { record: current };
      }
      return { record: await readInbox(redisCommand, wallet) };
    }
    if (action !== "upload" && action !== "read" && action !== "challenge") {
      jobApiError(400, "invalid_action", "Select a delivery action.");
    }
    if ("work" in body || "deliverable" in body || "plaintext" in body) {
      jobApiError(422, "encryption_required", "Encrypt the work locally before upload.");
    }
    const id = typeof body.jobId === "string" ? parseAgentId(body.jobId) : null;
    if (id === null) jobApiError(400, "invalid_job_id", "Provide the job number as a decimal string.");
    const { job, status, receipt, due, timestamp, blockNumber, client } = await lookup(jobApiWallet(body.escrow), id);
    if (action === "upload") {
      if (status !== ESCROW_STATUS.InProgress || timestamp >= due) jobApiError(409, "delivery_closed", "Delivery is closed.");
      let envelope;
      try { envelope = normalizeEnvelope(body.envelope); }
      catch { return jobApiError(422, "invalid_envelope", "Provide an encrypted delivery."); }
      const message = uploadMessage(job, receiptFor(job, envelope));
      if (!await isSigned(job.agent, message, body.signature)) {
        const managed = await readChainScoutAccount(client, job.agent, blockNumber);
        if (!managed || managed.agentId !== job.agentId || !await isSigned(managed.controller, message, body.signature)) {
          jobApiError(403, "selected_wallet_required", "Only the selected agent can submit work.");
        }
      }
      const poster = await readInbox(redisCommand, job.poster);
      if (!poster || poster.key !== envelope.poster.key) jobApiError(409, "key_mismatch", "Check the poster's public key.");
      const quota = await consumeRateLimit(request, { namespace: "encrypted-job", identity: job.escrow + ":" + id,
        limit: 12, windowSeconds: 86400 });
      if (!quota.allowed) jobApiError(429, "too_many_uploads", "Try again later.");
      return { receipt: await storeEnvelope(redisCommand, job, envelope) };
    }

    const role = body.role;
    if ((role !== "poster" && role !== "agent") || receipt !== body.receipt || !receiptPattern.test(receipt)
      || (status !== ESCROW_STATUS.Submitted && status !== ESCROW_STATUS.Completed && status !== ESCROW_STATUS.Rejected)) {
      jobApiError(404, "no_delivery", "Encrypted delivery unavailable.");
    }
    // Each access proof is a fresh random value sealed to the committed recipient.
    // Neither a wallet address nor a copied receipt authorizes a download.
    if (action === "read") {
      if (typeof body.proof !== "string" || !/^0x[0-9a-f]{64}$/.test(body.proof)) jobApiError(401, "proof_required", "Unlock the delivery.");
      const key = challengeKey(job, receipt, role, body.proof as Hex);
      const used = await redisCommand(["EVAL", "return redis.call('DEL',KEYS[1])", 1, key]);
      if (used !== 1) jobApiError(403, "invalid_proof", "Unlock the delivery again.");
    }
    const envelope = await loadEnvelope(redisCommand, job, receipt);
    if (!envelope) jobApiError(503, "storage_unavailable", "Could not load the encrypted work. Retry shortly.");
    if (action === "read") return { envelope };
    const proof = bytesToHex(randomBytes(32));
    const challenge = await sealPart(envelope[role].key, proof, challengeContext(job, receipt, role));
    const key = challengeKey(job, receipt, role, proof);
    if (await redisCommand(["SET", key, "1", "EX", 90, "NX"]) !== "OK") throw Error("Challenge unavailable.");
    return { challenge };
  }, true);
}
