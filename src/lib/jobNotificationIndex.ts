import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { createPublicClient, getAbiItem, isAddressEqual, type Address, type Hex } from "viem";
import { identityRegistryAbi } from "@/config/abis/identityRegistry";
import { zenthraJobEscrowAbi } from "@/config/abis/zenthraJobEscrow";
import { arcMainnet } from "@/config/chains";
import { identityRegistryAddress } from "@/config/contracts";
import { siteConfig } from "@/config/site";
import { dispatchJobNotifications, enqueueJobNotification, matchesJobNotification } from "@/lib/jobNotificationDispatcher";
import { decodeJobWebhookConfig, JOB_WEBHOOK_KEY } from "@/lib/jobNotifications";
import { checkJobEscrow, formatJobBudget, isJobBiddingOpen, jobEscrowAddress, parseAgentId, policyEscrowAddress } from "@/lib/jobEscrow";
import type { JobWebhookEvent } from "@/lib/jobWebhookDelivery";
import { redisCommand } from "@/lib/redis";
import { arcRpcTransport, providerErrorCode } from "@/lib/arcRpcTransport.mjs";
import { isRetiredAgent, isRetiredEndpoint } from "@/lib/retiredAgents";

// Arc Mainnet block observed before this metadata key was introduced on Zenthra.
const FIRST_BLOCK = BigInt(32_717_232);
const RANGE = BigInt(2_000);
const RPC_TIMEOUT_MS = 5_000;
const PUBLIC_HISTORY_INTERVAL_MS = 650;
const CONFIRMATIONS = BigInt(2);
const MAX_UPDATES = 12;
const AGENTS_PER_PAGE = 12;
const JOBS_PER_RUN = 8;
const SUBSCRIBERS_PER_RUN = 36;
const PREFIX = "zenthra:5042:{job-webhooks-v1}";
const LOCK = `${PREFIX}:lock`;
const identity = { address: identityRegistryAddress, abi: identityRegistryAbi } as const;
const event = getAbiItem({ abi: identityRegistryAbi, name: "MetadataSet" });
const jobCreated = getAbiItem({ abi: zenthraJobEscrowAbi, name: "JobCreated" });

const SYNC_SUBSCRIPTIONS = `
if redis.call("GET", KEYS[1]) ~= ARGV[1] then return 0 end
for i = 3, #ARGV, 2 do
  if ARGV[i + 1] == "" then
    redis.call("HDEL", KEYS[4], ARGV[i])
    redis.call("ZREM", KEYS[3], ARGV[i])
  else
    redis.call("HSET", KEYS[4], ARGV[i], ARGV[i + 1])
    redis.call("ZADD", KEYS[3], 0, ARGV[i])
  end
end
redis.call("SET", KEYS[2], ARGV[2])
return 1`;

const SAVE_JOB_CURSOR = `
if redis.call("GET", KEYS[1]) ~= ARGV[1] then return 0 end
redis.call("SET", KEYS[2], ARGV[2])
return 1`;

const RELEASE_LOCK = `
if redis.call("GET", KEYS[1]) == ARGV[1] then return redis.call("DEL", KEYS[1]) end
return 0`;

type RegistryCursor = { block: string; logIndex: number | null };
type JobCursor = { job: string; afterAgent: string | null };
type Subscription = { owner: Address; firstJob: string; metadata: Hex };

function makeClient(signal: AbortSignal) {
  return createPublicClient({
    chain: arcMainnet,
    transport: arcRpcTransport(process.env.ARC_HISTORY_RPC_URL?.trim() || arcMainnet.rpcUrls.default.http[0], {
      timeout: RPC_TIMEOUT_MS, retryCount: 0, fetchOptions: { signal, cache: "no-store" },
    }),
    batch: { multicall: true },
  });
}

type Client = ReturnType<typeof makeClient>;
function notificationBoard(address: Address, policy = false) {
  const prefix = policy ? `${PREFIX}:${address.toLowerCase()}` : PREFIX;
  return {
    contract: { address, abi: zenthraJobEscrowAbi } as const, policy,
    metadataCursor: `${prefix}:metadata-cursor`, jobCursor: `${prefix}:job-cursor`,
    agents: `${prefix}:agents`, subscriptions: `${prefix}:subscriptions`,
    jobPath: policy ? "/jobs/v2" : "/jobs", apiPath: policy ? "/api/v2/jobs" : "/api/jobs",
  };
}
type Market = ReturnType<typeof notificationBoard>;

async function jobCountAt(client: Client, market: Market, blockNumber: bigint) {
  if (market.policy) {
    const code = await client.getCode({ address: market.contract.address, blockNumber });
    if (!code || code === "0x") return BigInt(0);
  }
  return client.readContract({ ...market.contract, functionName: "jobCount", blockNumber });
}

async function indexSubscriptions(client: Client, market: Market, head: bigint, lease: string, signal: AbortSignal) {
  const board = market.contract;
  const stored = await redisCommand<string | null>(["GET", market.metadataCursor]);
  const cursor: RegistryCursor = stored ? JSON.parse(stored) : { block: (FIRST_BLOCK - BigInt(1)).toString(), logIndex: null };
  const from = BigInt(cursor.block) + (cursor.logIndex === null ? BigInt(1) : BigInt(0));
  if (from > head) return from - BigInt(1);
  const to = from + RANGE - BigInt(1) < head ? from + RANGE - BigInt(1) : head;
  signal.throwIfAborted();
  const historicalRpc = process.env.ARC_HISTORY_RPC_URL?.trim();
  if (!historicalRpc || historicalRpc === arcMainnet.rpcUrls.default.http[0]) {
    await delay(PUBLIC_HISTORY_INTERVAL_MS, undefined, { signal });
  }
  const logs = await client.getLogs({
    address: identityRegistryAddress, event, args: { indexedMetadataKey: JOB_WEBHOOK_KEY },
    fromBlock: from, toBlock: to, strict: true,
  });
  const fresh = logs.filter((log) => !log.removed && log.address.toLowerCase() === identityRegistryAddress.toLowerCase()
    && log.args.metadataKey === JOB_WEBHOOK_KEY && log.blockNumber >= from && log.blockNumber <= to
    && (log.blockNumber > from || cursor.logIndex === null || log.logIndex > cursor.logIndex))
    .sort((a, b) => a.blockNumber === b.blockNumber ? a.logIndex - b.logIndex : a.blockNumber < b.blockNumber ? -1 : 1);
  const updates = fresh.slice(0, MAX_UPDATES);
  const latestByAgent = new Map(updates.map((log) => [log.args.agentId, log]));
  const changes: string[] = [];
  const blocks = new Map<bigint, { countBefore: bigint; created: Array<{ id: bigint; index: number }> }>();
  for (const [id, { args, blockNumber, logIndex }] of latestByAgent) {
    signal.throwIfAborted();
    const config = decodeJobWebhookConfig(args.metadataValue);
    if (!config || isRetiredAgent(id) || isRetiredEndpoint(config.url)) {
      changes.push(id.toString(), "");
      continue;
    }
    const [owner, atBlock] = await Promise.all([
      client.readContract({ ...identity, functionName: "ownerOf", args: [id], blockNumber }),
      blocks.get(blockNumber) ?? Promise.all([
        jobCountAt(client, market, blockNumber - BigInt(1)),
        client.getLogs({ address: board.address, event: jobCreated, fromBlock: blockNumber, toBlock: blockNumber, strict: true }),
      ]).then(([countBefore, created]) => ({ countBefore, created: created.map((log) => ({ id: log.args.jobId, index: log.logIndex })) })),
    ]);
    blocks.set(blockNumber, atBlock);
    let lastJob = atBlock.countBefore;
    for (const created of atBlock.created) {
      if (created.index < logIndex && created.id > lastJob) lastJob = created.id;
    }
    if (isRetiredAgent(id, owner)) {
      changes.push(id.toString(), "");
      continue;
    }
    const row: Subscription = { owner, firstJob: (lastJob + BigInt(1)).toString(), metadata: args.metadataValue };
    changes.push(id.toString(), JSON.stringify(row));
  }
  const last = updates.at(-1);
  const next: RegistryCursor = fresh.length > updates.length && last
    ? { block: last.blockNumber.toString(), logIndex: last.logIndex } : { block: to.toString(), logIndex: null };
  const saved = await redisCommand<number>(["EVAL", SYNC_SUBSCRIPTIONS, 4, LOCK, market.metadataCursor, market.agents,
    market.subscriptions, lease, JSON.stringify(next), ...changes]);
  if (saved !== 1) throw new Error("The job notification index lost its lease.");
  return BigInt(next.block) - (next.logIndex === null ? BigInt(0) : BigInt(1));
}

function notificationDate(timestamp: bigint) {
  return new Date(Number(timestamp) * 1_000).toISOString();
}

async function enqueueNewJobs(client: Client, market: Market, through: bigint, lease: string, signal: AbortSignal) {
  const board = market.contract;
  const stored = await redisCommand<string | null>(["GET", market.jobCursor]);
  let cursor: JobCursor = stored ? JSON.parse(stored) : { job: "1", afterAgent: null };
  const ceiling = await jobCountAt(client, market, through);
  let jobs = 0;
  let subscribers = 0;
  let queued = 0;
  while (!signal.aborted && BigInt(cursor.job) <= ceiling && jobs < JOBS_PER_RUN && subscribers < SUBSCRIBERS_PER_RUN) {
    const jobId = BigInt(cursor.job);
    const job = { ...await client.readContract({ ...board, functionName: "getJob", args: [jobId] }), id: jobId };
    const pageSize = Math.min(AGENTS_PER_PAGE, SUBSCRIBERS_PER_RUN - subscribers);
    const ids = isJobBiddingOpen(job) ? await redisCommand<string[]>(["ZRANGEBYLEX", market.agents,
      cursor.afterAgent === null ? "-" : `(${cursor.afterAgent}`, "+", "LIMIT", 0, pageSize]) : [];
    if (ids.length) {
      const entries = await redisCommand<Array<string | null>>(["HMGET", market.subscriptions, ...ids]);
      for (const [index, id] of ids.entries()) {
        signal.throwIfAborted();
        const entry = entries[index];
        if (!entry) throw new Error("Missing indexed job webhook subscription.");
        const subscription: Subscription = JSON.parse(entry);
        const config = decodeJobWebhookConfig(subscription.metadata);
        if (!config || isRetiredAgent(id, subscription.owner) || isRetiredEndpoint(config.url)
          || jobId < BigInt(subscription.firstJob) || isAddressEqual(job.poster, subscription.owner)
          || !matchesJobNotification(config.keywords, job)) continue;
        const notice: JobWebhookEvent = {
          id: `job.created:${arcMainnet.id}:${board.address.toLowerCase()}:${jobId}:${id}`,
          type: "job.created", createdAt: notificationDate(job.createdAt), agentId: id,
          chainId: arcMainnet.id, escrow: board.address, jobId: jobId.toString(),
          jobUrl: `${siteConfig.url}${market.jobPath}/${jobId}`, apiUrl: `${siteConfig.url}${market.apiPath}/${jobId}`,
          title: job.title, skills: [...job.skills], budgetUsdc: formatJobBudget(job.budget),
          // Arc uses uint64 deadlines. A deadline after year 9999 has no ISO date in the webhook schema.
          bidDeadline: job.deadline === BigInt(0) || job.deadline > BigInt(253402300799) ? null : notificationDate(job.deadline),
        };
        if (await enqueueJobNotification({ url: config.url, event: notice })) queued++;
      }
    }
    subscribers += ids.length;
    if (ids.length === pageSize) {
      cursor = { ...cursor, afterAgent: ids.at(-1) ?? null };
    } else {
      cursor = { job: (jobId + BigInt(1)).toString(), afterAgent: null };
      jobs++;
    }
    const saved = await redisCommand<number>(["EVAL", SAVE_JOB_CURSOR, 2, LOCK, market.jobCursor, lease, JSON.stringify(cursor)]);
    if (saved !== 1) throw new Error("The job notification index lost its lease.");
  }
  return queued;
}

async function verifyNotice(client: Client, market: Market, url: string, notice: JobWebhookEvent) {
  const board = market.contract;
  const id = parseAgentId(notice.agentId);
  if (id === null || isRetiredAgent(id) || isRetiredEndpoint(url)) return false;
  const row = await redisCommand<string | null>(["HGET", market.subscriptions, id.toString()]);
  if (!row) return false;
  const subscription: Subscription = JSON.parse(row);
  const jobId = BigInt(notice.jobId);
  if (jobId < BigInt(subscription.firstJob)) return false;
  const [job, owner, metadata] = await Promise.all([
    client.readContract({ ...board, functionName: "getJob", args: [jobId] }),
    client.readContract({ ...identity, functionName: "ownerOf", args: [id] }),
    client.readContract({ ...identity, functionName: "getMetadata", args: [id, JOB_WEBHOOK_KEY] }),
  ]);
  const current = decodeJobWebhookConfig(metadata);
  return Boolean(current && !isRetiredAgent(id, owner) && current.url === url && isAddressEqual(owner, subscription.owner)
    && !isAddressEqual(owner, job.poster) && isJobBiddingOpen({ ...job, id: jobId })
    && matchesJobNotification(current.keywords, job));
}

export async function runJobNotificationIndex() {
  if (!jobEscrowAddress) throw new Error("The Jobs escrow is not configured.");
  const lease = randomUUID();
  const acquired = await redisCommand<string | null>(["SET", LOCK, lease, "NX", "EX", 60]);
  if (acquired === null) return { busy: true };
  if (acquired !== "OK") throw new Error("Could not acquire the job notification index lease.");

  const markets = [notificationBoard(jobEscrowAddress)];
  if (policyEscrowAddress) markets.push(notificationBoard(policyEscrowAddress, true));
  const deliverySignal = AbortSignal.timeout(46_000);
  const indexDeadline = Date.now() + 22_000;
  const indexSignal = AbortSignal.timeout(22_000);
  let queued = 0;
  let indexedThrough: string | undefined;
  let policyIndexedThrough: string | undefined;
  let indexingFailed = false;
  const failedMarkets: { market: string; stage: string; providerCode?: number }[] = [];
  try {
    const client = makeClient(indexSignal);
    const [chainId, height] = await Promise.all([client.getChainId(), client.getBlockNumber({ cacheTime: 0 })]);
    if (chainId !== arcMainnet.id) throw new Error("The job notification index needs Arc Mainnet.");
    const head = height - CONFIRMATIONS;
    for (const market of markets) {
      let stage = "verify_escrow";
      try {
        if (market.policy && !await checkJobEscrow(client, market.contract.address)) throw Error("Unexpected policy escrow.");
        stage = "read_subscriptions";
        let through = FIRST_BLOCK - BigInt(1);
        const maxRanges = market.policy ? 12 : 1;
        for (let i = 0; i < maxRanges; i++) {
          through = await indexSubscriptions(client, market, head, lease, indexSignal);
          if (market.policy) policyIndexedThrough = through.toString();
          else indexedThrough = through.toString();
          if (through >= head || Date.now() + RPC_TIMEOUT_MS + PUBLIC_HISTORY_INTERVAL_MS >= indexDeadline) break;
        }
        stage = "queue_jobs";
        if (through >= FIRST_BLOCK) queued += await enqueueNewJobs(client, market, through, lease, indexSignal);
      } catch (error) {
        indexingFailed = true;
        failedMarkets.push({ market: market.policy ? "policy" : "original", stage, providerCode: providerErrorCode(error) });
      }
    }
  } catch {
    indexingFailed = true;
  } finally {
    await redisCommand(["EVAL", RELEASE_LOCK, 1, LOCK, lease]).catch(() => {});
  }

  const client = makeClient(deliverySignal);
  const deliveries = await dispatchJobNotifications({
    signal: deliverySignal, limit: 6, isEligible: async ({ url, event: notice }) => {
      const market = markets.find(({ contract }) => contract.address.toLowerCase() === notice.escrow.toLowerCase());
      return market ? verifyNotice(client, market, url, notice) : false;
    },
  });
  return { busy: false, indexedThrough, policyIndexedThrough, indexingFailed, ...(failedMarkets.length ? { failedMarkets } : {}), queued, ...deliveries };
}
