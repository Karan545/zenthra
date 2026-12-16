import { setTimeout as delay } from "node:timers/promises";
import { createPublicClient, decodeEventLog, encodeEventTopics, http, isHex } from "viem";
import { identityRegistryAbi } from "@/config/abis/identityRegistry";
import { arcMainnet } from "@/config/chains";
import { identityRegistryAddress } from "@/config/contracts";
import { DIRECTORY_LISTED_VALUE, DIRECTORY_LISTING_KEY } from "@/lib/agentListing";
import { isRedisConfigured, redisCommand } from "@/lib/redis";

// The directory marker was introduced after this verified Arc Mainnet block.
const FIRST_BLOCK = BigInt(32_379_645);
const BLOCKS_PER_RANGE = BigInt(2_000);
const RANGES_PER_RUN = 4;
const CONFIRMATION_BLOCKS = BigInt(2);
const RPC_TIMEOUT_MS = 8_000;
const PUBLIC_RPC_INTERVAL_MS = 450;
// Leave time for the Redis commit inside the cron route's 30-second limit.
const SCAN_BUDGET_MS = 24_000;
const CURSOR = "zenthra:5042:{directory-v1}:cursor";
const LISTINGS = "zenthra:5042:{directory-v1}:listings";
const MARKERS = "zenthra:5042:{directory-v1}:markers";

const READ_DIRECTORY = `
local cursor = redis.call("GET", KEYS[1])
if not cursor then return nil end
local ids = redis.call("ZREVRANGE", KEYS[2], ARGV[1], ARGV[2])
local entries = {}
for _, id in ipairs(ids) do
  table.insert(entries, id)
  table.insert(entries, redis.call("HGET", KEYS[3], id) or "")
end
return {cursor, entries, redis.call("ZCARD", KEYS[2])}
`;

const UPSERT_LISTING = `
local function upsert(id, block, logIndex, value)
  local previous = redis.call("HGET", KEYS[3], id)
  if previous then
    local previousBlock, previousLogIndex = string.match(previous, "^(%d+):(%d+):")
    if tonumber(previousBlock) > tonumber(block)
      or (previousBlock == block and tonumber(previousLogIndex) >= tonumber(logIndex)) then
      return
    end
  end
  redis.call("ZADD", KEYS[2], block, id)
  redis.call("HSET", KEYS[3], id, block .. ":" .. logIndex .. ":" .. value)
end
`;

// Compare the cursor inside Redis so two overlapping runs can never roll it
// back, skip a range, or overwrite newer listing markers with older ones.
const COMMIT_DIRECTORY = UPSERT_LISTING + `
local cursor = redis.call("GET", KEYS[1]) or ""
if cursor ~= ARGV[1] then return 0 end
for i = 3, #ARGV, 4 do
  upsert(ARGV[i], ARGV[i + 1], ARGV[i + 2], ARGV[i + 3])
end
redis.call("SET", KEYS[1], ARGV[2])
return 1
`;

const RECORD_LISTING = UPSERT_LISTING + `
upsert(ARGV[1], ARGV[2], ARGV[3], ARGV[4])
redis.call("SET", KEYS[1], ARGV[5], "NX")
return 1
`;

type Listing = { id: string; listingBlock: number; isListed: boolean };
type ListingEvent = Listing & { logIndex: number };
type IndexedDirectory = { ids: Listing[]; indexedThrough: string; total: number };

function listingArgs({ id, listingBlock, logIndex, isListed }: ListingEvent) {
  return [id, listingBlock, logIndex, isListed ? "1" : "0"];
}

/** Record a marker that the caller already verified in an Arc Mainnet receipt. */
export async function recordIndexedDirectoryListing(listing: ListingEvent): Promise<void> {
  if (!/^\d+$/.test(listing.id) || !Number.isSafeInteger(listing.listingBlock)
    || listing.listingBlock < Number(FIRST_BLOCK)
    || !Number.isSafeInteger(listing.logIndex) || listing.logIndex < 0
    || typeof listing.isListed !== "boolean") {
    throw new Error("Invalid verified directory listing.");
  }
  await redisCommand<number>([
    "EVAL", RECORD_LISTING, 3, CURSOR, LISTINGS, MARKERS,
    ...listingArgs(listing), (FIRST_BLOCK - BigInt(1)).toString(),
  ]);
}

export async function readIndexedDirectoryIds(
  offset = 0,
  limit = 250,
): Promise<IndexedDirectory | null> {
  if (!Number.isSafeInteger(offset) || offset < 0
    || !Number.isSafeInteger(limit) || limit < 1 || limit > 250
    || !Number.isSafeInteger(offset + limit)) {
    throw new Error("Invalid directory index page.");
  }
  if (process.env.NODE_ENV !== "production" && !isRedisConfigured()) return null;

  const row = await redisCommand<[string, string[], number] | null>([
    "EVAL", READ_DIRECTORY, 3, CURSOR, LISTINGS, MARKERS, offset, offset + limit - 1,
  ]);
  if (row === null) return null;
  const [indexedThrough, entries, total] = row;
  if (!/^\d+$/.test(indexedThrough) || !Number.isSafeInteger(total) || total < 0
    || !Array.isArray(entries) || entries.length % 2 !== 0) {
    throw new Error("Invalid directory index data.");
  }
  const ids: Listing[] = [];
  for (let i = 0; i < entries.length; i += 2) {
    const id = entries[i];
    const marker = /^(\d+):\d+:([01])$/.exec(entries[i + 1]);
    const listingBlock = Number(marker?.[1]);
    if (!/^\d+$/.test(id) || !marker || !Number.isSafeInteger(listingBlock)) {
      throw new Error("Invalid indexed listing.");
    }
    ids.push({ id, listingBlock, isListed: marker[2] === "1" });
  }
  return { ids, indexedThrough, total };
}

function eventTopics() {
  const [signature, , key] = encodeEventTopics({
    abi: identityRegistryAbi,
    eventName: "MetadataSet",
    args: { indexedMetadataKey: DIRECTORY_LISTING_KEY },
  });
  if (!signature || !key || !isHex(signature) || !isHex(key)) {
    throw new Error("Invalid ERC-8004 directory event topics.");
  }
  return [signature, null, key] as const;
}

export async function indexDirectory() {
  const startedAt = Date.now();
  const publicRpc = arcMainnet.rpcUrls.default.http[0];
  const rpcUrl = process.env.ARC_HISTORY_RPC_URL?.trim() || publicRpc;
  const publicRpcDelay = rpcUrl.replace(/\/$/, "") === publicRpc ? PUBLIC_RPC_INTERVAL_MS : 0;
  const client = createPublicClient({
    chain: arcMainnet,
    transport: http(rpcUrl, {
      timeout: RPC_TIMEOUT_MS,
      retryCount: 0,
    }),
  });
  const [previous, chainId, head] = await Promise.all([
    redisCommand<string | null>(["GET", CURSOR]),
    client.getChainId(),
    client.getBlockNumber({ cacheTime: 0 }),
  ]);
  if (chainId !== arcMainnet.id) throw new Error("Directory index needs an Arc Mainnet RPC.");
  if (previous !== null && !/^\d+$/.test(previous)) {
    throw new Error("Invalid directory index cursor.");
  }
  const cursor = previous === null ? FIRST_BLOCK - BigInt(1) : BigInt(previous);
  const target = head - CONFIRMATION_BLOCKS;
  if (cursor >= target) {
    return { indexedThrough: cursor.toString(), targetBlock: target.toString(), updated: false };
  }

  const topics = eventTopics();
  const listings = new Map<string, ListingEvent>();
  let through = cursor;
  for (let index = 0; index < RANGES_PER_RUN && through < target; index++) {
    if (Date.now() - startedAt + publicRpcDelay + RPC_TIMEOUT_MS > SCAN_BUDGET_MS) break;
    // The shared public RPC throttles bursts of historical log requests.
    if (publicRpcDelay) await delay(publicRpcDelay);
    const from = through + BigInt(1);
    const end = through + BLOCKS_PER_RANGE;
    const to = end > target ? target : end;
    const logs = await client.request({
      method: "eth_getLogs",
      params: [{
        address: identityRegistryAddress,
        topics: [...topics],
        fromBlock: `0x${from.toString(16)}`,
        toBlock: `0x${to.toString(16)}`,
      }],
    }).catch(() => null);
    if (!logs) break;
    for (const log of logs) {
      if (!log.blockNumber || !log.logIndex || log.removed
        || log.address.toLowerCase() !== identityRegistryAddress.toLowerCase()) {
        throw new Error("The directory index received an incomplete Arc event.");
      }
      const block = BigInt(log.blockNumber);
      const listingBlock = Number(block);
      const logIndex = Number(BigInt(log.logIndex));
      if (block < from || block > to || !Number.isSafeInteger(listingBlock)
        || !Number.isSafeInteger(logIndex) || logIndex < 0) {
        throw new Error("The directory index received an event outside its scan range.");
      }
      const { args } = decodeEventLog({
        abi: identityRegistryAbi,
        eventName: "MetadataSet",
        data: log.data,
        topics: log.topics,
      });
      if (args.metadataKey !== DIRECTORY_LISTING_KEY) {
        throw new Error("The directory index received an unexpected Arc event.");
      }
      const id = args.agentId.toString();
      const older = listings.get(id);
      if (!older || older.listingBlock < listingBlock
        || (older.listingBlock === listingBlock && older.logIndex < logIndex)) {
        listings.set(id, { id, listingBlock, logIndex, isListed: args.metadataValue === DIRECTORY_LISTED_VALUE });
      }
    }
    through = to;
  }
  if (through === cursor) throw new Error("Could not read directory events from Arc.");

  const applied = await redisCommand<number>([
    "EVAL", COMMIT_DIRECTORY, 3, CURSOR, LISTINGS, MARKERS, previous ?? "", through.toString(),
    ...Array.from(listings.values()).flatMap(listingArgs),
  ]);
  return {
    indexedThrough: (applied === 1 ? through : cursor).toString(),
    targetBlock: target.toString(),
    updated: applied === 1,
  };
}
