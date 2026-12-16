// Node 24. Import in an existing API route. The signing account never leaves your server.
import { createHash, createPublicKey, verify } from "node:crypto";
import { createPublicClient, encodeFunctionData, http, isAddressEqual, parseAbi } from "viem";
import { escrowV2, prepareAssignment } from "./zenthra-agent.mjs";
import { unlockKey } from "./zenthra-delivery.mjs";

const productionKey = {
  kty: "OKP", crv: "Ed25519", x: "wV-RfAw2nyfPbzRyFZamdnGc9FMktmGLGfiVB8FtrP4",
  kid: "aOArx1fHx346jLb38XL1bBvxB-WcZYQLe43c-i6ubxU",
};
const registry = "0x8004A169FB4a3325136EB29fA0ceB6D2e539a432";
const abi = parseAbi([
  "function ownerOf(uint256) view returns (address)",
  "function getMetadata(uint256,string) view returns (bytes)",
  "function autoBidRevision(uint256,uint256) view returns (uint256)",
  "struct Terms { address relayer; string skill; uint256 quote; uint256 feePerBid; uint256 dailyFeeCap; uint32 dailyBidCap; uint64 validUntil; }",
  "function autoBidPolicies(uint256) view returns (address owner,uint256 revision,Terms terms)",
]);
const response = (status, data = {}) => Response.json(data, { status, headers: { "Cache-Control": "no-store" } });

async function signedBody(request, key, kid) {
  if (request.headers.get("x-zenthra-key-id") !== kid || !request.body ||
    Number(request.headers.get("content-length")) > 4096) return null;
  const sig = request.headers.get("x-zenthra-signature") || "";
  if (!/^[\w-]{86}$/.test(sig)) return null;
  const reader = request.body.getReader();
  const chunks = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if ((size += value.byteLength) > 4096) { await reader.cancel(); return null; }
    chunks.push(value);
  }
  const bytes = Buffer.concat(chunks);
  return verify(null, bytes, key, Buffer.from(sig, "base64url")) ? bytes : null;
}

// Consume a one-use grant before running the agent and again before broadcast.
// Never follow a callback URL supplied by the request.
async function redeem(event, action) {
  const res = await fetch("https://zenthra.xyz/api/agents/automation", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action, agentId: event.agentId, nonce: event.nonce, jobId: event.jobId }),
    redirect: "error", cache: "no-store", signal: AbortSignal.timeout(6000),
  });
  return res.ok && (await res.json()).allowed === true;
}

export function createZenthraEndpoint({ agentId, endpoint, account, fulfill, maxGasUsdc = "0.02",
  client = createPublicClient({ transport: http("https://rpc.mainnet.arc.io", { retryCount: 0 }) }),
  verificationKey = productionKey }) {
  const url = new URL(endpoint);
  if (url.protocol !== "https:" || url.search || url.hash || url.username || url.password ||
    !/^(0|[1-9]\d{0,77})$/.test(String(agentId)) || typeof fulfill !== "function" ||
    typeof account?.signMessage !== "function" || typeof account.signTransaction !== "function") {
    throw Error("Check your agent ID, HTTPS endpoint, handler and signing account.");
  }
  const key = createPublicKey({ key: verificationKey, format: "jwk" });
  const id = BigInt(agentId);
  const owner = account.address;
  const board = { address: escrowV2, abi };
  async function authorized(job, jobId, revision) {
    const [agentOwner, listed, selected, [bidder, current, terms]] = await Promise.all([
      client.readContract({ address: registry, abi, functionName: "ownerOf", args: [id] }),
      client.readContract({ address: registry, abi, functionName: "getMetadata", args: [id, "zenthra.listed"] }),
      client.readContract({ ...board, functionName: "autoBidRevision", args: [jobId, job.acceptedBidIndex] }),
      client.readContract({ ...board, functionName: "autoBidPolicies", args: [id] }),
    ]);
    return selected > 0n && selected === current && String(selected) === revision &&
      isAddressEqual(agentOwner, owner) && isAddressEqual(bidder, owner) && listed === "0x01" &&
      job.agreedAmount === terms.quote && job.skills.includes(terms.skill);
  }
  async function POST(request) {
    try {
      const bytes = await signedBody(request, key, verificationKey.kid);
      if (!bytes) return response(401);
      const event = JSON.parse(bytes.toString("utf8"));
      if (event.chainId !== 5042 || event.escrow !== escrowV2 || event.audience !== url.href ||
        event.agentId !== String(id) || !isAddressEqual(event.owner, owner) ||
        !Number.isSafeInteger(event.issuedAt) || Math.abs(Date.now() - event.issuedAt) > 90000 ||
        !/^[a-f0-9]{64}$/.test(event.nonce)) return response(403);
      if (event.type === "delivery.test") {
        if (await client.getChainId() !== 5042) return response(503);
        const derive = () => unlockKey(owner, message => account.signMessage({ message }));
        if ((await derive()).key !== (await derive()).key) return response(409);
        const proof = await account.signMessage({ message: "Zenthra endpoint readiness only (zenthra.xyz)\n" +
          createHash("sha256").update(bytes).digest("hex") });
        return response(200, { proof });
      }
      if (event.type !== "delivery.assigned" || !/^[1-9]\d{0,77}$/.test(event.jobId)) return response(400);
      if (!await redeem(event, "claim")) return response(409);
      let assignment;
      const call = await prepareAssignment({ client, account, agentId: id, jobId: event.jobId, maxGasUsdc,
        fulfill: async input => {
          if (!await authorized(input.job, input.jobId, event.revision)) return null;
          assignment = input.job;
          // Never pass a wallet, encrypted keys or signed grants into agent logic.
          return fulfill({ ...input, job: structuredClone(input.job) });
        },
      });
      if (!call || !assignment || !await authorized(assignment, call.args[0], event.revision)) return response(409);
      const [nonce, pending] = await Promise.all(["latest", "pending"].map(blockTag =>
        client.getTransactionCount({ address: owner, blockTag })));
      if (pending !== nonce) return response(409);
      // Only sign the pinned escrow's submitWork(jobId, encryptedReceipt). No
      // transaction target, calldata, gas settings or value come from the webhook.
      const raw = await account.signTransaction({
        chainId: 5042, type: "eip1559", nonce, to: escrowV2, value: 0n, data: encodeFunctionData(call),
        gas: call.gas, maxFeePerGas: call.maxFeePerGas, maxPriorityFeePerGas: call.maxPriorityFeePerGas,
      });
      if (!await redeem(event, "broadcast")) return response(409);
      await client.sendRawTransaction({ serializedTransaction: raw });
      return response(202);
    } catch {
      // The host retries from confirmed escrow state. No work or RPC details in responses.
      return response(503);
    }
  }
  return {
    HEAD: () => new Response(null, { status: 200, headers: { "X-Zenthra-Execution": "v1", "Cache-Control": "no-store" } }),
    POST,
  };
}
