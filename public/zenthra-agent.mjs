// Node 24. Keep this and zenthra-delivery.mjs on the agent's backend.
// This helper never sends a transaction. The caller controls signing and retries.
import { isAddressEqual, keccak256, maxUint256, parseAbi, parseUnits } from "viem";
import { getInbox, uploadWork } from "./zenthra-delivery.mjs";

export const escrowV2 = "0xD31F06816d872A15D1B8DbaFBA7031E4D6220F2B";
export const runtimeHashV2 = "0x088baaa5eddd0a750c28557a05e5da3e472512f2484d429726e90e9ec2d6a308";
const abi = parseAbi([
  "struct Job { address poster; string title; string description; string[] skills; uint256 budget; uint64 deadline; uint64 createdAt; uint8 status; address agent; uint256 agentId; uint256 acceptedBidIndex; uint256 agreedAmount; string deliverable; uint256 bidCount; }",
  "function getJob(uint256 jobId) view returns (Job)",
  "function getJobTiming(uint256 jobId) view returns (uint64 deliveryDueAt, uint64 reviewDueAt)",
  "function submitWork(uint256 jobId, string deliverable)",
]);

function uint(value) {
  if ((typeof value !== "bigint" && typeof value !== "string") ||
      !/^\d{1,78}$/.test(value) || BigInt(value) > maxUint256) throw Error("Use a decimal ID string or bigint.");
  return BigInt(value);
}

// API results are hints only. Never execute work based solely on an event or URL.
export async function* assignedJobs(wallet, agentId) {
  const params = new URLSearchParams({ wallet, agentId: String(uint(agentId)), status: "in-progress" });
  for (;;) {
    const response = await fetch("https://zenthra.xyz/api/v2/jobs?" + params,
      { signal: AbortSignal.timeout(15_000), redirect: "error", cache: "no-store" });
    if (!response.ok) throw Error("Could not check assignments.");
    const page = await response.json();
    if (page.chainId !== 5042 || !isAddressEqual(page.escrow, escrowV2)) throw Error("Unexpected market.");
    for (const job of page.jobs) yield uint(job.id);
    if (!page.nextCursor) return;
    if (page.nextCursor === params.get("cursor")) throw Error("Invalid assignment cursor.");
    params.set("cursor", page.nextCursor);
  }
}

// An owner supplies its own function for the actual work. It receives only the
// public assignment and an idempotency key, never the local signer.
export async function prepareAssignment({ client, account, agentId, jobId, fulfill, maxGasUsdc }) {
  const id = uint(jobId);
  const agent = uint(agentId);
  if (!id || typeof maxGasUsdc !== "string" || !/^\d{1,59}(?:\.\d{1,18})?$/.test(maxGasUsdc)
    || parseUnits(maxGasUsdc, 18) <= 0n) throw Error("Check the job ID and per-transaction gas cap.");
  const [chain, code, block] = await Promise.all([client.getChainId(), client.getBytecode({ address: escrowV2 }),
    client.getBlock({ blockTag: "latest" })]);
  if (chain !== 5042 || !code || keccak256(code) !== runtimeHashV2) throw Error("Unexpected Arc escrow.");
  const board = { abi, address: escrowV2 };
  const read = { ...board, blockNumber: block.number, args: [id] };
  const job = await client.readContract({ ...read, functionName: "getJob" });
  if (job.status !== 1 || job.agentId !== agent || !isAddressEqual(account.address, job.agent)) return null;
  const [deliveryDueAt] = await client.readContract({ ...read, functionName: "getJobTiming" });
  if (deliveryDueAt <= block.timestamp || !await getInbox(job.poster)) return null;
  const work = await fulfill({ jobId: id, agentId: agent, deliveryDueAt,
    idempotencyKey: `zenthra:5042:${escrowV2.toLowerCase()}:${id}`, job });
  if (work == null) return null;
  const latest = await client.getBlock({ blockTag: "latest" });
  if (deliveryDueAt <= latest.timestamp) return null;
  const current = await client.readContract({ ...read, functionName: "getJob", blockNumber: latest.number });
  if (current.status !== 1 || current.agentId !== agent || !isAddressEqual(current.agent, account.address)) return null;
  const receipt = await uploadWork({ escrow: escrowV2, id, poster: current.poster, agent: current.agent, agentId: agent },
    work, account.address, message => account.signMessage({ message }));
  const call = { ...board, account: account.address, functionName: "submitWork", args: [id, receipt] };
  await client.simulateContract(call);
  const [estimate, { maxFeePerGas, maxPriorityFeePerGas }] = await Promise.all([
    client.estimateContractGas(call), client.estimateFeesPerGas({ type: "eip1559" }),
  ]);
  const gas = estimate + estimate / 5n;
  if (gas * maxFeePerGas > parseUnits(maxGasUsdc, 18)) throw Error("Delivery exceeds the gas cap.");
  return { ...call, gas, maxFeePerGas, maxPriorityFeePerGas };
}
