import { randomBytes } from "node:crypto";
import { isAddressEqual, type Address } from "viem";
import { getMarketContext } from "@/app/api/jobs/_server";
import { identityRegistryAbi } from "@/config/abis/identityRegistry";
import { identityRegistryAddress } from "@/config/contracts";
import { DIRECTORY_LISTED_VALUE, DIRECTORY_LISTING_KEY } from "@/lib/agentListing";
import { autoBidPolicyAbi, autoBidService } from "@/lib/autoBidPolicy";
import { readInbox } from "@/lib/deliveryStore";
import { sendExecutionEvent } from "@/lib/jobWebhookDelivery";
import { parseJobWebhookConfig } from "@/lib/jobNotifications";
import { executionPrefix } from "@/lib/policyRelayRedis.mjs";
import { redisCommand } from "@/lib/redis";
import { isRetiredAgent, isRetiredEndpoint } from "@/lib/retiredAgents";

export type Binding = {
  agentId: string; owner: Address; revision: string; url: string; connection: string; after: string;
};
export const executionNonce = () => randomBytes(32).toString("hex");
export function executionKeys() {
  if (!autoBidService) throw Error("No bidding service.");
  const prefix = executionPrefix(autoBidService.relay);
  return {
    queue: prefix + "queue",
    binding: (id: string) => prefix + "binding:" + id,
    challenge: (nonce: string) => prefix + "challenge:" + nonce,
    grant: (stage: string, nonce: string) => prefix + stage + ":" + nonce,
    wallet: (owner: Address) => prefix + "wallet:" + owner.toLowerCase(),
    attempts: (member: string) => prefix + "attempts:" + member,
  };
}

export function executionUrl(input: unknown) {
  const url = parseJobWebhookConfig({ url: input, keywords: [] })?.url;
  return url && !isRetiredEndpoint(url) ? url : null;
}

export async function currentBinding(id: string): Promise<Binding | null> {
  const raw = await redisCommand<string | null>(["GET", executionKeys().binding(id)]);
  return raw ? JSON.parse(raw) : null;
}

export async function executionPolicy(agentId: string) {
  const { client, contract } = await getMarketContext(true);
  const id = BigInt(agentId);
  const block = await client.getBlock({ blockTag: "latest" });
  const blockNumber = block.number;
  const registry = { address: identityRegistryAddress, abi: identityRegistryAbi, blockNumber };
  const [owner, listed, [bidder, revision, terms]] = await Promise.all([
    client.readContract({ ...registry, functionName: "ownerOf", args: [id] }),
    client.readContract({ ...registry, functionName: "getMetadata", args: [id, DIRECTORY_LISTING_KEY] }),
    client.readContract({ address: contract.address, abi: autoBidPolicyAbi, blockNumber,
      functionName: "autoBidPolicies", args: [id] }),
  ]);
  const enabled = Boolean(autoBidService && listed === DIRECTORY_LISTED_VALUE && !isRetiredAgent(agentId, owner)
    && isAddressEqual(bidder, owner) && isAddressEqual(terms.relayer, autoBidService.relay) && terms.feePerBid === autoBidService.fee);
  return { owner, enabled, revision: String(revision), terms, block, client, contract };
}

// Reserve a queue entry before any outbound call. A crash leaves it eligible
// for the next scheduled pass. Never trust a webhook response as settlement.
const reserve = `local score = redis.call("ZSCORE",KEYS[1],ARGV[1])
if not score or tonumber(score) > tonumber(ARGV[2]) then return 0 end
redis.call("ZADD",KEYS[1],ARGV[3],ARGV[1]); return 1`;
const countAttempt = `local n = redis.call("INCR",KEYS[1])
if n == 1 then redis.call("EXPIRE",KEYS[1],1296000) end
return n`;

export async function dispatchAssignment(member: string, send = sendExecutionEvent) {
  const keys = executionKeys();
  const now = Date.now();
  if (!await redisCommand(["EVAL", reserve, 1, keys.queue, member, now, now + 240000])) return "busy";
  const [agentId, jobId, block] = member.split(":");
  const done = async () => {
    await redisCommand(["ZREM", keys.queue, member]);
    return "closed";
  };
  const binding = await currentBinding(agentId);
  if (!binding || binding.agentId !== agentId || BigInt(block) <= BigInt(binding.after) ||
    executionUrl(binding.url) !== binding.url) return done();
  const policy = await executionPolicy(agentId);
  const { client, contract, owner, revision, terms } = policy;
  if (policy.block.number < BigInt(block) + BigInt(2)) return "confirming";
  if (!policy.enabled || revision !== binding.revision || !isAddressEqual(owner, binding.owner)) return done();
  const id = BigInt(jobId);
  const read = { ...contract, args: [id] as const, blockNumber: policy.block.number };
  const [job, [due]] = await Promise.all([
    client.readContract({ ...read, functionName: "getJob" }),
    client.readContract({ ...read, functionName: "getJobTiming" }),
  ]);
  if (job.status !== 1 || job.agentId !== BigInt(agentId) || !isAddressEqual(job.agent, owner)
    || job.agreedAmount !== terms.quote || !job.skills.includes(terms.skill) || due <= policy.block.timestamp) return done();
  const selected = await client.readContract({ address: contract.address, abi: autoBidPolicyAbi,
    functionName: "autoBidRevision", args: [id, job.acceptedBidIndex], blockNumber: policy.block.number });
  if (!selected || String(selected) !== revision) return done();
  if (!await readInbox(redisCommand, job.poster)) return "waiting-inbox";
  if (await redisCommand(["GET", keys.attempts(member)]).then(Number) >= 5) return done();
  const nonce = executionNonce();
  if (await redisCommand(["SET", keys.wallet(owner), nonce, "NX", "EX", 120]) !== "OK") return "busy";
  if ((await currentBinding(agentId))?.connection !== binding.connection) return done();
  if (await redisCommand<number>(["EVAL", countAttempt, 1, keys.attempts(member)]) > 5) return done();
  const grant = JSON.stringify({ agentId, jobId, connection: binding.connection });
  if (await redisCommand(["SET", keys.grant("claim", nonce), grant, "EX", 90, "NX"]) !== "OK") throw Error("Grant unavailable.");
  const accepted = await send(binding.url, { type: "delivery.assigned", agentId, owner, revision,
    escrow: contract.address, jobId, nonce });
  return accepted ? "sent" : "retry";
}

export async function runEndpointDeliveries() {
  if (!autoBidService || process.env.ZENTHRA_POLICY_RELAY_MODE !== "hosted") return { state: "disabled" };
  const keys = executionKeys();
  const due = await redisCommand<string[]>(["ZRANGEBYSCORE", keys.queue, "-inf", Date.now(), "LIMIT", 0, 4]);
  const attempts = await Promise.allSettled(due.map(member => dispatchAssignment(member)));
  return { state: "checked", checked: due.length, failed: attempts.filter(a => a.status === "rejected").length };
}

export async function wakeEndpoint(agentId: string, jobId: string, block: string) {
  const keys = executionKeys();
  if (!await currentBinding(agentId)) return;
  const member = [agentId, jobId, block].join(":");
  await redisCommand(["ZADD", keys.queue, "NX", 0, member]);
  await dispatchAssignment(member);
}
