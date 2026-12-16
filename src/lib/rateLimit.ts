import { createHash } from "node:crypto";
import { isIP } from "node:net";
import { isRedisConfigured, redisCommand } from "@/lib/redis";

const CONSUME_SCRIPT = `
local count = redis.call("INCR", KEYS[1])
local ttl = redis.call("TTL", KEYS[1])
if ttl < 0 then
  redis.call("EXPIRE", KEYS[1], ARGV[1])
  ttl = tonumber(ARGV[1])
end
return {count, ttl}
`;

type RateLimitOptions = {
  namespace: string;
  limit: number;
  windowSeconds: number;
  identity?: string;
};

type RateLimitResult = {
  allowed: boolean;
  limit: number;
  remaining: number;
  retryAfter: number;
};

function clientIp(request: Request): string {
  // Vercel supplies this header at its edge. Outside Vercel, avoid trusting
  // arbitrary forwarded headers and use the shared fallback bucket.
  const ip = process.env.VERCEL === "1"
    ? request.headers.get("x-vercel-forwarded-for")?.split(",", 1)[0]?.trim()
    : undefined;
  return ip && isIP(ip) ? ip : "unknown";
}

export async function consumeRateLimit(
  request: Request,
  { namespace, limit, windowSeconds, identity }: RateLimitOptions,
): Promise<RateLimitResult> {
  if (!/^[a-z0-9-]+$/.test(namespace) || !Number.isSafeInteger(limit) || limit < 1
    || !Number.isSafeInteger(windowSeconds) || windowSeconds < 1) {
    throw new Error("Invalid rate-limit configuration.");
  }
  if (process.env.NODE_ENV !== "production" && !isRedisConfigured()) {
    return { allowed: true, limit, remaining: limit, retryAfter: 0 };
  }
  const id = createHash("sha256").update(identity ?? clientIp(request)).digest("hex");
  const key = `zenthra:rate:v1:${namespace}:${id}`;
  const [count, ttl] = await redisCommand<[number, number]>([
    "EVAL", CONSUME_SCRIPT, 1, key, windowSeconds,
  ]);
  if (!Number.isSafeInteger(count) || count < 1 || !Number.isSafeInteger(ttl)) {
    throw new Error("Redis returned an invalid rate-limit result.");
  }
  return {
    allowed: count <= limit,
    limit,
    remaining: Math.max(0, limit - count),
    retryAfter: Math.max(1, ttl),
  };
}
