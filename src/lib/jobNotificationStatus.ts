import { createHash } from "node:crypto";
import { parseAgentId } from "@/lib/jobEscrow";
import { redisCommand } from "@/lib/redis";

export const jobNotificationQueuePrefix = "zenthra:5042:{job-webhooks-v1}";
export const jobAlertStatusTtlSeconds = 14 * 24 * 60 * 60;
export const jobAlertHistoryLimit = 20;

export type JobAlertAttempt = {
  id: string;
  type: "job.test" | "job.created";
  state: "delivered" | "failed" | "retrying";
  at: number;
  status: number | null;
  attempt: number;
  jobId: string | null;
  nextRetryAt: number | null;
};

export type JobAlertStatus = {
  enabled: boolean;
  lastDeliveredAt: number | null;
  pendingRetries: number;
  attempts: JobAlertAttempt[];
};

export function jobAlertStatusKeys(agentId: string, url: string) {
  const id = parseAgentId(agentId);
  if (id === null) throw new Error("Invalid job notification agent ID.");
  const endpoint = createHash("sha256").update(url).digest("hex");
  const prefix = `${jobNotificationQueuePrefix}:status:${id}:${endpoint}`;
  return [`${prefix}:history`, `${prefix}:retries`, `${prefix}:last-delivered`] as const;
}

// The dispatcher uses this function inside the same Redis script as lease settlement.
export const jobAlertStatusLua = `
local function writeStatus(history, retries, lastDelivered, entry, eventId, at, retryUntil, deliveredAt, ttl, limit)
  if entry ~= "" then
    redis.call("LPUSH", history, entry)
    redis.call("LTRIM", history, 0, limit - 1)
    redis.call("EXPIRE", history, ttl)
  end
  if eventId ~= "" then
    redis.call("ZREMRANGEBYSCORE", retries, "-inf", at)
    if retryUntil > at then
      redis.call("ZADD", retries, retryUntil, eventId)
      redis.call("EXPIRE", retries, ttl)
    else
      redis.call("ZREM", retries, eventId)
    end
  end
  if deliveredAt > 0 and deliveredAt >= (tonumber(redis.call("GET", lastDelivered)) or 0) then
    redis.call("SET", lastDelivered, deliveredAt, "EX", ttl)
  end
end
`;

const record = `${jobAlertStatusLua}
writeStatus(KEYS[1], KEYS[2], KEYS[3], ARGV[1], "", tonumber(ARGV[2]), 0, 0, tonumber(ARGV[3]), tonumber(ARGV[4]))
return 1
`;

const readStatus = `
return {redis.call("LRANGE", KEYS[1], 0, tonumber(ARGV[1]) - 1),
  redis.call("ZCOUNT", KEYS[2], "(" .. ARGV[2], "+inf"),
  redis.call("GET", KEYS[3]) or "0"}
`;

// Test attempts append history without changing the live dispatcher's retry or delivery state.
export async function recordJobAlertAttempt({
  agentId, url, id, type, state, at, status, attempt, jobId, nextRetryAt,
}: JobAlertAttempt & { agentId: string; url: string }, redis = redisCommand) {
  const keys = jobAlertStatusKeys(agentId, url);
  const result = await redis<number>([
    "EVAL", record, keys.length, ...keys,
    JSON.stringify({ id, type, state, at, status, attempt, jobId, nextRetryAt } satisfies JobAlertAttempt),
    at, jobAlertStatusTtlSeconds, jobAlertHistoryLimit,
  ]);
  if (result !== 1) throw new Error("The job alert status could not be recorded.");
}

export async function getJobAlertStatus(
  agentId: string,
  url: string | null,
  { redis = redisCommand, now = Date.now }: { redis?: typeof redisCommand; now?: () => number } = {},
): Promise<JobAlertStatus> {
  if (!url) return { enabled: false, lastDeliveredAt: null, pendingRetries: 0, attempts: [] };
  const keys = jobAlertStatusKeys(agentId, url);
  const [entries, pendingRetries, lastDelivered] = await redis<[string[], number, string]>([
    "EVAL", readStatus, keys.length, ...keys, jobAlertHistoryLimit, now(),
  ]);
  const attempts = entries.map((entry): JobAlertAttempt => {
    const { id, type, state, at, status, attempt, jobId, nextRetryAt } = JSON.parse(entry) as JobAlertAttempt;
    // Test event IDs contain the wallet authorization nonce. Expose an opaque activity ID.
    return { id: createHash("sha256").update(id).digest("hex"), type, state, at, status, attempt, jobId, nextRetryAt };
  }).sort((a, b) => b.at - a.at);
  return {
    enabled: true,
    lastDeliveredAt: Number(lastDelivered) || null,
    pendingRetries,
    attempts,
  };
}
