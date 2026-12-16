import { createPublicClient, http, isHex, type Address, type Hex, type Log, type PublicClient } from "viem";
import { unstable_cache } from "next/cache";
import { arcMainnet } from "@/config/chains";
import { getArcPublicClient } from "@/lib/arcClient";

type EventTopics = [Hex, ...Array<Hex | null>];
type ExplorerLog = {
  blockNumber: string;
  data: Hex;
  logIndex: string;
  topics: Array<Hex | null>;
  transactionHash: Hex;
};

const EXPLORER_LOG_LIMIT = 1_000;
const RECENT_BLOCKS = BigInt(1_000);
const RPC_HISTORY_BATCH_SIZE = BigInt(9_999);
const PUBLIC_HISTORY_BUDGET_MS = 9_000;

function readRpcLogs(client: PublicClient, address: Address, topics: EventTopics, fromBlock: bigint, toBlock: bigint) {
  if (fromBlock > toBlock) return Promise.resolve([]);
  return client.request({
    method: "eth_getLogs",
    params: [{ address, topics, fromBlock: `0x${fromBlock.toString(16)}`, toBlock: `0x${toBlock.toString(16)}` }],
  });
}

const readFinalizedBatch = unstable_cache(
  (address: Address, topics: EventTopics, from: string, to: string) =>
    readRpcLogs(getArcPublicClient(), address, topics, BigInt(from), BigInt(to)),
  ["zenthra-arc-event-batch-v1"],
  { revalidate: false }
);

async function readRpcHistory(client: PublicClient, address: Address, topics: EventTopics, from: bigint, to: bigint, boundedFallback: boolean) {
  if (from > to) return { logs: [], complete: true };
  const historicalUrl = process.env.ARC_HISTORY_RPC_URL?.trim();
  if (historicalUrl) {
    const archive = createPublicClient({ chain: arcMainnet, transport: http(historicalUrl, { timeout: 12_000, retryCount: 0 }) });
    try {
      if (await archive.getChainId() === arcMainnet.id) {
        return { logs: await readRpcLogs(archive, address, topics, from, to), complete: true };
      }
    } catch {
      // The public RPC can still serve bounded history.
    }
  }
  if (!boundedFallback) throw new Error("Feedback archive is temporarily unavailable");

  const pending = [];
  for (let start = from; start <= to; start += RPC_HISTORY_BATCH_SIZE) {
    const end = start + RPC_HISTORY_BATCH_SIZE - BigInt(1);
    if (end > to) {
      pending.push(() => readRpcLogs(client, address, topics, start, to));
    } else {
      pending.push(() => readFinalizedBatch(address, topics, start.toString(), end.toString()));
    }
  }

  // Read final blocks newest-first on a cold start. Completed batches are
  // cached across requests, freeing later reads to backfill earlier blocks.
  const selected = pending.reverse();
  const deadline = Date.now() + PUBLIC_HISTORY_BUDGET_MS;
  const logs = [];
  let complete = true;
  for (let start = 0; start < selected.length; start += 3) {
    if (Date.now() >= deadline) return { logs, complete: false };
    const results = await Promise.allSettled(selected.slice(start, start + 3).map((read) => read()));
    for (const result of results) {
      if (result.status === "fulfilled") logs.push(...result.value);
      else complete = false;
    }
  }
  return { logs, complete };
}

async function readIndexedLogs(
  address: Address,
  topics: EventTopics,
  fromBlock: bigint,
  toBlock: bigint
): Promise<ExplorerLog[]> {
  const apiKey = process.env.ARC_BLOCKSCOUT_API_KEY?.trim();
  const url = apiKey
    ? new URL(`https://api.blockscout.com/${arcMainnet.id}/api`)
    : new URL("/api", arcMainnet.blockExplorers.default.url);
  if (apiKey) url.searchParams.set("apikey", apiKey);
  url.searchParams.set("module", "logs");
  url.searchParams.set("action", "getLogs");
  url.searchParams.set("address", address);
  url.searchParams.set("fromBlock", String(fromBlock));
  url.searchParams.set("toBlock", String(toBlock));
  topics.forEach((topic, index) => {
    if (!topic) return;
    url.searchParams.set(`topic${index}`, topic);
    if (index > 0) url.searchParams.set(`topic0_${index}_opr`, "and");
  });

  const response = await fetch(url, { signal: AbortSignal.timeout(7_000) });
  if (!response.ok) throw new Error("Arc explorer unavailable");
  const body = await response.json() as { status?: string; message: string; result: ExplorerLog[] | string };
  if (/no (logs|records) found/i.test(body.message)) return [];
  if (body.status === "0" || !Array.isArray(body.result)) throw new Error("Arc explorer could not read events");
  if (body.result.length < EXPLORER_LOG_LIMIT) return body.result;
  if (fromBlock === toBlock) throw new Error("Too many events in a single Arc block");

  const middle = (fromBlock + toBlock) / BigInt(2);
  const [earlier, later] = await Promise.all([
    readIndexedLogs(address, topics, fromBlock, middle),
    readIndexedLogs(address, topics, middle + BigInt(1), toBlock),
  ]);
  return earlier.concat(later);
}

/** Combine indexed history with the RPC tail so new transactions appear before explorer indexing. */
export async function getArcEventLogs(client: PublicClient, address: Address, topics: EventTopics, firstBlock?: bigint) {
  const head = await client.getBlockNumber({ cacheTime: 0 });
  const tailStart = head >= RECENT_BLOCKS ? head - RECENT_BLOCKS + BigInt(1) : BigInt(0);
  const from = firstBlock ?? BigInt(0);
  if (from > head) return { logs: [], incomplete: false };
  const [indexed, recent] = await Promise.allSettled([
    readIndexedLogs(address, topics, from, head).then((logs) => ({ logs, complete: true })).catch(async (error) => {
      if (firstBlock === undefined && !process.env.ARC_HISTORY_RPC_URL) throw error;
      return readRpcHistory(client, address, topics, from, tailStart - BigInt(1), firstBlock !== undefined);
    }),
    readRpcLogs(client, address, topics, tailStart > from ? tailStart : from, head),
  ]);
  if (indexed.status === "rejected" && recent.status === "rejected") {
    throw new Error("Could not load Arc events");
  }

  const logs = new Map<string, Omit<ExplorerLog, "topics"> & { topics: Log["topics"] }>();
  const matches = (log: Pick<ExplorerLog, "topics">) => topics.every((topic, index) =>
    topic == null || topic.toLowerCase() === log.topics[index]?.toLowerCase()
  );
  for (const result of [indexed.status === "fulfilled" ? indexed.value.logs : [], recent.status === "fulfilled" ? recent.value : []]) {
    for (const log of result) {
      if (!log.blockNumber || !log.logIndex || !log.transactionHash || !matches(log)) continue;
      const normalized = {
        blockNumber: log.blockNumber,
        data: log.data,
        logIndex: log.logIndex === "0x" ? "0x0" : log.logIndex,
        topics: log.topics.filter((topic): topic is Hex => topic !== null) as Log["topics"],
        transactionHash: log.transactionHash,
      };
      if (!isHex(normalized.blockNumber) || !isHex(normalized.logIndex)) continue;
      logs.set(`${log.transactionHash}:${BigInt(normalized.logIndex)}`, normalized);
    }
  }

  return {
    logs: [...logs.values()].sort((a, b) => Number(BigInt(b.blockNumber) - BigInt(a.blockNumber)) ||
      Number(BigInt(b.logIndex) - BigInt(a.logIndex))),
    incomplete: indexed.status === "rejected" || !indexed.value.complete || recent.status === "rejected",
  };
}
