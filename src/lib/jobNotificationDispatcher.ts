import { createHash, randomUUID } from "node:crypto";
import { parseAgentId } from "@/lib/jobEscrow";
import {
  jobAlertHistoryLimit, jobAlertStatusKeys, jobAlertStatusLua, jobAlertStatusTtlSeconds,
  jobNotificationQueuePrefix, type JobAlertAttempt,
} from "@/lib/jobNotificationStatus";
import { sendJobWebhook, type JobWebhookEvent } from "@/lib/jobWebhookDelivery";
import { redisCommand } from "@/lib/redis";

const queuePrefix = jobNotificationQueuePrefix;
const dueQueue = `${queuePrefix}:due`;
const pendingTtlSeconds = 3 * 24 * 60 * 60;
const retainedTtlSeconds = 14 * 24 * 60 * 60;
const leaseMs = 60_000;
const maxAttempts = 8;
const maxBatchSize = 24;
const concurrency = 3;

// The due score doubles as a lease expiry, so a crashed worker's delivery
// becomes claimable again without a repair pass. All keys share a hash slot.
const enqueue = `
if redis.call("EXISTS", KEYS[2]) == 1 then return 0 end
redis.call("HSET", KEYS[2], "payload", ARGV[2], "attempts", 0)
redis.call("EXPIRE", KEYS[2], ARGV[4])
redis.call("ZADD", KEYS[1], ARGV[3], ARGV[1])
return 1
`;

const claim = `
local due = redis.call("ZSCORE", KEYS[1], ARGV[1])
if not due or tonumber(due) > tonumber(ARGV[2]) then return nil end
local payload = redis.call("HGET", KEYS[2], "payload")
if not payload then
  redis.call("ZREM", KEYS[1], ARGV[1])
  return nil
end
local attempt = redis.call("HINCRBY", KEYS[2], "attempts", 1)
redis.call("HSET", KEYS[2], "lease", ARGV[4])
redis.call("ZADD", KEYS[1], ARGV[3], ARGV[1])
return {payload, attempt}
`;

const settle = `${jobAlertStatusLua}
if redis.call("HGET", KEYS[2], "lease") ~= ARGV[2] then return 0 end
if #KEYS == 5 then
  local at = tonumber(ARGV[5])
  local retryUntil = 0
  if tonumber(ARGV[3]) > 0 then
    retryUntil = math.min(tonumber(ARGV[6]), at + redis.call("PTTL", KEYS[2]))
  end
  writeStatus(KEYS[3], KEYS[4], KEYS[5], ARGV[7], ARGV[1], at, retryUntil, tonumber(ARGV[8]), tonumber(ARGV[9]), tonumber(ARGV[10]))
end
if tonumber(ARGV[3]) > 0 then
  redis.call("HDEL", KEYS[2], "lease")
  redis.call("ZADD", KEYS[1], ARGV[3], ARGV[1])
else
  redis.call("HDEL", KEYS[2], "payload", "attempts", "lease")
  redis.call("HSET", KEYS[2], "complete", 1)
  redis.call("EXPIRE", KEYS[2], ARGV[4])
  redis.call("ZREM", KEYS[1], ARGV[1])
end
return 1
`;

export type JobNotification = { url: string; event: JobWebhookEvent };
type DispatchResult = { delivered: number; retried: number; discarded: number };
type DispatchOutcome = keyof DispatchResult;

function notificationId(eventId: string) {
  return createHash("sha256").update(eventId).digest("hex");
}

function stateKey(id: string) {
  return `${queuePrefix}:notice:${id}`;
}

function normalizeText(value: string) {
  return value.normalize("NFKC").toLowerCase().replace(/[\s\p{Pd}]+/gu, " ").trim();
}

export function matchesJobNotification(
  keywords: readonly string[],
  job: { title: string; description: string; skills: readonly string[] },
): boolean {
  if (keywords.length === 0) return true;
  const fields = [job.title, job.description, ...job.skills].map(normalizeText);
  return keywords.some((value) => {
    const word = normalizeText(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    if (!word) return false;
    const boundary = "[^\\p{L}\\p{M}\\p{N}_+#]";
    const pattern = new RegExp(`(?:^|${boundary})${word}(?:$|${boundary})`, "u");
    return fields.some((field) => pattern.test(field));
  });
}

export async function enqueueJobNotification(
  notice: JobNotification,
  { redis = redisCommand, now = Date.now }: { redis?: typeof redisCommand; now?: () => number } = {},
): Promise<boolean> {
  const id = notificationId(notice.event.id);
  const result = await redis<number>([
    "EVAL", enqueue, 2, dueQueue, stateKey(id), id, JSON.stringify(notice), now(), pendingTtlSeconds,
  ]);
  if (result !== 0 && result !== 1) throw new Error("The job notification could not be queued.");
  return result === 1;
}

function readNotice(payload: string, id: string): JobNotification | null {
  try {
    const notice = JSON.parse(payload) as JobNotification;
    if (typeof notice.url !== "string" || notice.event?.type !== "job.created" || typeof notice.event.id !== "string"
      || typeof notice.event.agentId !== "string" || parseAgentId(notice.event.agentId) === null
      || notificationId(notice.event.id) !== id) return null;
    return notice;
  } catch {
    return null;
  }
}

export async function dispatchJobNotifications({
  isEligible,
  redis = redisCommand,
  send = sendJobWebhook,
  limit = 9,
  now = Date.now,
  signal,
}: {
  isEligible: (notice: JobNotification) => Promise<boolean>;
  redis?: typeof redisCommand;
  send?: typeof sendJobWebhook;
  limit?: number;
  now?: () => number;
  signal?: AbortSignal;
}): Promise<DispatchResult> {
  if (!Number.isInteger(limit) || limit < 1 || limit > maxBatchSize) {
    throw new Error(`Job notification batch size must be between 1 and ${maxBatchSize}.`);
  }
  const result = { delivered: 0, retried: 0, discarded: 0 };
  if (signal?.aborted) return result;
  const ids = await redis<string[]>(["ZRANGEBYSCORE", dueQueue, "-inf", now(), "LIMIT", 0, limit]);

  async function deliver(id: string): Promise<DispatchOutcome | null> {
    if (!/^[a-f0-9]{64}$/.test(id)) throw new Error("Invalid queued job notification ID.");
    if (signal?.aborted) return null;
    const lease = randomUUID();
    const startedAt = now();
    const entry = await redis<[string, number] | null>([
      "EVAL", claim, 2, dueQueue, stateKey(id), id, startedAt, startedAt + leaseMs, lease,
    ]);
    if (!entry) return null;

    const [payload, attempt] = entry;
    const notice = readNotice(payload, id);
    let outcome: DispatchOutcome = "discarded";
    let nextAt = 0;
    let attempted = false;
    let responseStatus: number | null = null;
    // Check state against Arc before every attempted POST, including retries.
    const deadline = notice?.event.bidDeadline === null ? Infinity : Date.parse(notice?.event.bidDeadline ?? "");
    if (notice && Number.isSafeInteger(attempt) && attempt <= maxAttempts && deadline > now()) {
      try {
        if (await isEligible(notice) && deadline > now()) {
          signal?.throwIfAborted();
          attempted = true;
          const { status } = await send(notice.url, notice.event);
          responseStatus = status;
          if (status >= 200 && status < 300) outcome = "delivered";
          else if (status === 408 || status === 425 || status === 429 || status >= 500) outcome = "retried";
        }
      } catch {
        outcome = "retried";
      }
      if (outcome === "retried") {
        const retryAt = now() + Math.min(30 * 60_000, 60_000 * 2 ** (attempt - 1));
        if (attempt < maxAttempts && retryAt < deadline) nextAt = retryAt;
        else outcome = "discarded";
      }
    }

    const at = now();
    const statusKeys = notice ? jobAlertStatusKeys(notice.event.agentId, notice.url) : [];
    const recordedAttempt: JobAlertAttempt | null = notice && attempted ? {
      id: notice.event.id,
      type: notice.event.type,
      state: outcome === "delivered" ? "delivered" : nextAt ? "retrying" : "failed",
      at,
      status: responseStatus,
      attempt,
      jobId: notice.event.jobId,
      nextRetryAt: nextAt || null,
    } : null;
    const committed = await redis<number>([
      "EVAL", settle, 2 + statusKeys.length, dueQueue, stateKey(id), ...statusKeys,
      id, lease, nextAt, retainedTtlSeconds, at, Number.isFinite(deadline) ? deadline : Number.MAX_SAFE_INTEGER,
      recordedAttempt ? JSON.stringify(recordedAttempt) : "", outcome === "delivered" ? at : 0,
      jobAlertStatusTtlSeconds, jobAlertHistoryLimit,
    ]);
    if (committed !== 0 && committed !== 1) throw new Error("The job notification outcome could not be recorded.");
    return committed === 1 ? outcome : null;
  }

  for (let offset = 0; offset < ids.length && !signal?.aborted; offset += concurrency) {
    const outcomes = await Promise.allSettled(ids.slice(offset, offset + concurrency).map(deliver));
    for (const outcome of outcomes) {
      if (outcome.status === "rejected") throw outcome.reason;
      if (outcome.value) result[outcome.value]++;
    }
  }
  return result;
}
