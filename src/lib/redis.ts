type RedisConfig = { url: string; token: string };
type RedisArgument = string | number;
type RedisResponse<T> = { result?: T; error?: unknown };

const REDIS_TIMEOUT_MS = 5_000;

function readConfig(): RedisConfig | null {
  const upstash = {
    url: process.env.UPSTASH_REDIS_REST_URL?.trim(),
    token: process.env.UPSTASH_REDIS_REST_TOKEN?.trim(),
  };
  const kv = {
    url: process.env.KV_REST_API_URL?.trim(),
    token: process.env.KV_REST_API_TOKEN?.trim(),
  };
  const pair = upstash.url && upstash.token ? upstash : kv;
  if (!pair.url || !pair.token) return null;

  let url: URL;
  try {
    url = new URL(pair.url);
  } catch {
    throw new Error("Invalid Redis REST URL.");
  }
  if (
    (url.protocol !== "https:" && process.env.NODE_ENV === "production")
    || !["https:", "http:"].includes(url.protocol)
    || url.username || url.password || url.search || url.hash
  ) {
    throw new Error("Invalid Redis REST URL.");
  }
  return { url: url.toString(), token: pair.token };
}

export function isRedisConfigured(): boolean {
  return readConfig() !== null;
}

export async function redisCommand<T>(command: readonly RedisArgument[], timeoutMs = REDIS_TIMEOUT_MS): Promise<T> {
  const config = readConfig();
  if (!config) throw new Error("A Redis REST URL and token are required.");

  let response: Response;
  try {
    response = await fetch(config.url, {
      method: "POST",
      headers: {
        authorization: `Bearer ${config.token}`,
        "content-type": "application/json",
      },
      body: JSON.stringify(command),
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch {
    throw new Error("Redis is temporarily unavailable.");
  }

  const body = await response.json().catch((): null => null) as RedisResponse<T> | null;
  if (!response.ok || !body || body.error !== undefined || !Object.hasOwn(body, "result")) {
    throw new Error("The Redis command could not be completed.");
  }
  return body.result as T;
}
