import { cache } from "react";
import { unstable_cache } from "next/cache";
import { decodeEventLog, encodeEventTopics, isAddressEqual, keccak256, parseAbi, parseEventLogs, toBytes, type Address, type Hash, type PublicClient } from "viem";
import { erc20Abi, reputationRegistryAbi } from "@/config/abis";
import { zenthraJobEscrowAbi } from "@/config/abis/zenthraJobEscrow";
import { reputationRegistryAddress, usdcAddress } from "@/config/contracts";
import { getArcPublicClient } from "@/lib/arcClient";
import { getArcEventLogs } from "@/lib/arcEventLogs";
import { shortenAddress } from "@/lib/format";
import { ESCROW_STATUS, jobEscrowAddress, policyEscrowAddress } from "@/lib/jobEscrow";
import type { AgentFeedbackSummary, FeedbackItem } from "@/hooks/useAgentFeedback";

const RECENT_REVIEW_COUNT = 12;
const completedEscrowAbi = parseAbi(["event JobApproved(uint256 indexed jobId, uint256 agentAmount, uint256 posterRefund)"]);
const reputation = { address: reputationRegistryAddress, abi: reputationRegistryAbi } as const;

function readFeedbackFile(uri: string, hash: Hash): { comment?: string; payment?: Hash } {
  const data = /^data:application\/json;base64,([A-Za-z0-9+/=]+)$/.exec(uri)?.[1];
  if (!data || data.length > 16_384) return {};
  try {
    const text = Buffer.from(data, "base64").toString("utf8");
    if (keccak256(toBytes(text)) !== hash) return {};
    const decoded = JSON.parse(text) as { comment?: unknown; proofOfPayment?: { txHash?: unknown } } | null;
    const payment = decoded?.proofOfPayment?.txHash;
    return {
      comment: typeof decoded?.comment === "string" ? decoded.comment.slice(0, 1_000) : undefined,
      payment: typeof payment === "string" && /^0x[0-9a-f]{64}$/i.test(payment) ? payment as Hash : undefined,
    };
  } catch {
    return {};
  }
}

async function paidViaEscrow(client: PublicClient, hash: Hash, agentId: bigint, reviewer: Address, reviewBlock: bigint): Promise<boolean> {
  const escrows = [jobEscrowAddress, policyEscrowAddress].filter((item): item is Address => Boolean(item));
  if (!escrows.length) return false;
  const receipt = await client.getTransactionReceipt({ hash });
  if (receipt.status !== "success" || receipt.blockNumber > reviewBlock) return false;
  for (const event of parseEventLogs({ abi: completedEscrowAbi, eventName: "JobApproved", logs: receipt.logs })) {
    const escrow = escrows.find(address => isAddressEqual(event.address, address));
    if (!escrow || event.args.agentAmount === BigInt(0)) continue;
    const job = await client.readContract({
      address: escrow, abi: zenthraJobEscrowAbi, functionName: "getJob", args: [event.args.jobId],
    });
    if (job.status !== ESCROW_STATUS.Completed || job.agentId !== agentId || !isAddressEqual(job.poster, reviewer) ||
        job.agreedAmount !== event.args.agentAmount) continue;
    const transfers = parseEventLogs({ abi: erc20Abi, eventName: "Transfer", logs: receipt.logs });
    if (transfers.some((transfer) => isAddressEqual(transfer.address, usdcAddress) &&
      isAddressEqual(transfer.args.from, escrow) && isAddressEqual(transfer.args.to, job.agent) &&
      transfer.args.value === job.agreedAmount)) return true;
  }
  return false;
}

const readLatestAgentFeedback = unstable_cache(async (id: number): Promise<AgentFeedbackSummary> => {
  const agentId = BigInt(id);
  const client = getArcPublicClient();
  const reviewers = await client.readContract({ ...reputation, functionName: "getClients", args: [agentId] });
  if (reviewers.length === 0) return { count: 0, uniqueWallets: 0, averageScore: null, items: [] };

  const [topic0, topic1] = encodeEventTopics({ abi: reputationRegistryAbi, eventName: "NewFeedback", args: { agentId } });
  if (typeof topic0 !== "string" || typeof topic1 !== "string") throw new Error("Invalid feedback event topics");
  const [summary, records, events] = await Promise.all([
    client.readContract({ ...reputation, functionName: "getSummary", args: [agentId, [...new Set(reviewers)], "", ""] }),
    client.readContract({ ...reputation, functionName: "readAllFeedback", args: [agentId, [], "", "", false] }),
    getArcEventLogs(client, reputationRegistryAddress, [topic0, topic1]).catch(() => ({ logs: [], incomplete: true })),
  ]);

  const [count, value, decimals] = summary;
  const [clients, indexes, scores, scoreDecimals, tags1, tags2] = records;
  const recordKey = (wallet: Address, index: bigint) => `${wallet.toLowerCase()}:${index}`;
  const active = new Map(clients.map((reviewer, index) => [recordKey(reviewer, indexes[index]), {
    client: reviewer, clientLabel: shortenAddress(reviewer), index: indexes[index].toString(),
    score: Number(scores[index]) / 10 ** scoreDecimals[index], tag1: tags1[index], tag2: tags2[index],
  }]));
  const recent: Promise<FeedbackItem>[] = [];
  for (const log of events.logs) {
    if (recent.length === RECENT_REVIEW_COUNT) break;
    const { args } = decodeEventLog({ abi: reputationRegistryAbi, eventName: "NewFeedback", data: log.data, topics: log.topics });
    const key = recordKey(args.clientAddress, args.feedbackIndex);
    const feedback = active.get(key);
    if (!feedback) continue;
    active.delete(key);
    const { comment, payment } = readFeedbackFile(args.feedbackURI, args.feedbackHash);
    recent.push((async () => ({
      ...feedback, comment, transactionHash: log.transactionHash,
      paidViaEscrow: Boolean(payment && await paidViaEscrow(client, payment, agentId, args.clientAddress, BigInt(log.blockNumber)).catch(() => false)),
    }))());
  }
  const items = await Promise.all(recent);
  const needsHistory = items.length < Math.min(Number(count), RECENT_REVIEW_COUNT);
  if (needsHistory) items.push(...[...active.values()].reverse().slice(0, RECENT_REVIEW_COUNT - items.length));

  return {
    count: Number(count),
    uniqueWallets: new Set(clients.map((reviewer) => reviewer.toLowerCase())).size,
    averageScore: count > BigInt(0) ? Number(value) / 10 ** decimals : null,
    items,
    incomplete: events.incomplete && needsHistory,
  };
}, ["agent-feedback"], { revalidate: 15 });

export const readAgentFeedback = cache(readLatestAgentFeedback);
