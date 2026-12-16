import { formatUnits, isAddressEqual, keccak256, stringToHex } from "viem";
import { identityRegistryAbi } from "@/config/abis/identityRegistry";
import { identityRegistryAddress } from "@/config/contracts";
import { autoBidPolicyAbi } from "@/lib/autoBidPolicy";
import { bidPolicyState, type BidOffer, type BidPreview } from "@/lib/bidEligibility";
import { DIRECTORY_LISTED_VALUE, DIRECTORY_LISTING_KEY } from "@/lib/agentListing";
import { activeEnrollment, deliveryController } from "@/lib/chainscout/enrollment.mjs";
import { chainScoutAccountAbi } from "@/lib/chainscout/account";
import { walletReportTag } from "@/lib/chainscout/report";
import { hostedRelayConfig, hostedRelayEnabled, hostedRelayClient } from "@/lib/hostedPolicyRelay.mjs";
import { RedisPolicyRelayStore } from "@/lib/policyRelayRedis.mjs";
import { redisCommand } from "@/lib/redis";
import { isRetiredAgent } from "@/lib/retiredAgents";

const pageSize = 24;

export async function readBidPreview(page: number, agentId?: string): Promise<BidPreview> {
  if (!hostedRelayEnabled()) throw Error("Relay unavailable");
  const config = hostedRelayConfig();
  const client = hostedRelayClient(config);
  const store = new RedisPolicyRelayStore(config, redisCommand);
  const [block, chain, scope, cursor, day, reserved, balance, enrollment, rows, code] = await Promise.all([
    client.getBlock({ blockTag: "latest" }), client.getChainId(), store.get("scope"), store.cursor(config.start),
    store.get("day"), store.get("reserved"), client.getBalance({ address: config.relayer }),
    activeEnrollment(deliveryController()), store.policyRows(page * pageSize, pageSize + 1, agentId) as Promise<string[]>,
    client.getBytecode({ address: config.address }),
  ]);
  const now = Number(block.timestamp);
  const today = new Date(now * 1000).toISOString().slice(0, 10);
  if (chain !== 5042 || !code || keccak256(code) !== config.runtimeHash || scope !== store.scope || Math.abs(Date.now() / 1000 - now) > 60 ||
      block.number - cursor.block > BigInt(2000) || !balance ||
      (day === today && BigInt(reserved || 0) >= config.maxDay)) throw Error("Relay unavailable");

  // Recheck the indexed revision, listing, ownership and limits at the same block.
  const board = { address: config.address, abi: autoBidPolicyAbi, blockNumber: block.number } as const;
  const registry = { address: identityRegistryAddress, abi: identityRegistryAbi, blockNumber: block.number } as const;
  async function offer(row: string): Promise<BidOffer | null> {
    const [tag, fee, agent, revision] = row.split(":");
    if (fee !== String(config.fee) || isRetiredAgent(agent)) return null;
    const id = BigInt(agent);
    const [owner, marker, [policyOwner, current, terms]] = await Promise.all([
      client.readContract({ ...registry, functionName: "ownerOf", args: [id] }),
      client.readContract({ ...registry, functionName: "getMetadata", args: [id, DIRECTORY_LISTING_KEY] }),
      client.readContract({ ...board, functionName: "autoBidPolicies", args: [id] }),
    ]);
    if (marker !== DIRECTORY_LISTED_VALUE || isRetiredAgent(id, owner) || !isAddressEqual(owner, policyOwner) ||
        String(current) !== revision || keccak256(stringToHex(terms.skill)) !== tag) return null;
    const [credit, usage] = await Promise.all([
      client.readContract({ ...board, functionName: "autoBidCredits", args: [id, owner] }),
      client.readContract({ ...board, functionName: "autoBidUsage", args: [id, owner] }),
    ]);
    if (bidPolicyState(terms, credit, usage, { relay: config.relayer, fee: config.fee }, block.timestamp) !== "ready") return null;
    const testAgent = enrollment?.agentId === agent && isAddressEqual(enrollment.account, owner);
    if (testAgent) {
      const reporter = await client.readContract({ address: owner, abi: chainScoutAccountAbi, functionName: "reporter", blockNumber: block.number });
      if (!isAddressEqual(reporter, config.relayer) || terms.skill !== walletReportTag) return null;
    }
    return { agentId: agent, owner, skill: terms.skill, quoteUsdc: formatUnits(terms.quote, 6),
      validUntil: String(terms.validUntil), requiresAddress: testAgent, testAgent };
  }

  const results = await Promise.allSettled(rows.slice(0, pageSize).map(offer));
  const offers: BidOffer[] = [];
  let incomplete = false;
  for (const result of results) {
    if (result.status === "rejected") incomplete = true;
    else if (result.value) offers.push(result.value);
  }
  return { offers, checkedAt: now, relay: config.relayer, incomplete, nextPage: rows.length > pageSize ? page + 1 : null };
}
