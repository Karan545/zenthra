import { createHash } from "node:crypto";
import { BaseError, ContractFunctionRevertedError, createPublicClient, http, type Hex } from "viem";
import { identityRegistryAbi } from "@/config/abis/identityRegistry";
import { arcMainnet } from "@/config/chains";
import { identityRegistryAddress } from "@/config/contracts";
import { parseAgentId } from "@/lib/jobEscrow";
import { recordJobAlertAttempt } from "@/lib/jobNotificationStatus";
import { decodeJobWebhookConfig, JOB_WEBHOOK_KEY, jobWebhookTestMessage } from "@/lib/jobNotifications";
import { getJobWebhookPublicKey, sendJobWebhook, type JobWebhookTestEvent } from "@/lib/jobWebhookDelivery";
import { consumeRateLimit } from "@/lib/rateLimit";
import { isRetiredAgent, isRetiredEndpoint, retirementNotice } from "@/lib/retiredAgents";
import { redisCommand } from "@/lib/redis";

export const runtime = "nodejs";
export const maxDuration = 45;

const MAX_BODY_BYTES = 10_000;
const BODY_TIMEOUT_MS = 5_000;
const MAX_SIGNATURE_AGE_MS = 120_000;
const MAX_CLOCK_SKEW_MS = 15_000;
const client = createPublicClient({
  chain: arcMainnet,
  transport: http(arcMainnet.rpcUrls.default.http[0], { timeout: 5_000, retryCount: 0 }),
});

// Only admitted requests consume the destination and service quotas. A single
// agent that exceeds its quota cannot exhaust the shared quota with retries.
const ADMIT_TEST = `
if redis.call("EXISTS", KEYS[1]) == 1 then return {-1, 0} end
for i = 2, #KEYS do
  local limit = tonumber(ARGV[(i - 2) * 2 + 2])
  if tonumber(redis.call("GET", KEYS[i]) or "0") >= limit then
    return {0, redis.call("TTL", KEYS[i])}
  end
end
if not redis.call("SET", KEYS[1], 1, "NX", "EX", ARGV[1]) then return {-1, 0} end
for i = 2, #KEYS do
  if redis.call("INCR", KEYS[i]) == 1 then
    redis.call("EXPIRE", KEYS[i], ARGV[(i - 2) * 2 + 3])
  end
end
return {1, 0}
`;

type TestAuthorization = { requestedAt: number; nonce: string; signature: Hex };

class TestError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function problem(status: number, code: string, message: string, retryAfter?: number) {
  const headers = new Headers({ "Cache-Control": "no-store" });
  if (retryAfter !== undefined) headers.set("Retry-After", String(Math.max(1, retryAfter)));
  return Response.json({ error: message, code }, { status, headers });
}

function requireFreshSignature(requestedAt: number) {
  const age = Date.now() - requestedAt;
  if (!Number.isSafeInteger(requestedAt) || age > MAX_SIGNATURE_AGE_MS || age < -MAX_CLOCK_SKEW_MS) {
    throw new TestError(400, "expired_authorization", "Sign a fresh test alert request and try again.");
  }
}

async function readAuthorization(request: Request): Promise<TestAuthorization> {
  if (request.headers.get("content-type")?.split(";", 1)[0].trim().toLowerCase() !== "application/json") {
    throw new TestError(415, "unsupported_media_type", "Send an application/json request.");
  }
  const invalidInput = new TestError(400, "invalid_authorization", "Provide a timestamp, nonce, and wallet signature.");
  const tooLarge = new TestError(413, "request_too_large", "The test alert request is too large.");
  if (Number(request.headers.get("content-length")) > MAX_BODY_BYTES) throw tooLarge;
  if (!request.body) throw invalidInput;

  const reader = request.body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new TestError(408, "request_timeout", "The test alert request timed out.")), BODY_TIMEOUT_MS);
  });
  let size = 0;
  let data = "";
  let body: unknown;
  try {
    while (true) {
      const { value, done } = await Promise.race([reader.read(), timeout]);
      if (done) break;
      size += value.byteLength;
      if (size > MAX_BODY_BYTES) throw tooLarge;
      data += decoder.decode(value, { stream: true });
    }
    body = JSON.parse(data + decoder.decode());
  } catch (error) {
    void reader.cancel().catch(() => {});
    throw error instanceof TestError ? error : invalidInput;
  } finally {
    clearTimeout(timer);
    reader.releaseLock();
  }

  if (typeof body !== "object" || body === null || Array.isArray(body)) throw invalidInput;
  const { requestedAt, nonce, signature } = body as Record<string, unknown>;
  if (typeof requestedAt !== "number" || typeof nonce !== "string"
    || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(nonce)
    || typeof signature !== "string" || !/^0x(?:[0-9a-fA-F]{2}){1,4096}$/.test(signature)) {
    throw invalidInput;
  }
  requireFreshSignature(requestedAt);
  return { requestedAt, nonce, signature: signature as Hex };
}

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const id = parseAgentId((await params).id);
  if (id === null) return problem(400, "invalid_agent_id", "Provide a valid Agent ID.");
  if (isRetiredAgent(id)) return problem(410, "agent_retired", retirementNotice);
  const agentId = id.toString();

  try {
    const ingress = await consumeRateLimit(request, { namespace: "job-alert-test", limit: 20, windowSeconds: 60 });
    if (!ingress.allowed) return problem(429, "rate_limited", "Too many test requests. Try again shortly.", ingress.retryAfter);
    const { requestedAt, nonce, signature } = await readAuthorization(request);
    if (!getJobWebhookPublicKey()) return problem(503, "unavailable", "Test alerts are temporarily unavailable.");

    const registry = { address: identityRegistryAddress, abi: identityRegistryAbi } as const;
    const [owner, metadata] = await Promise.allSettled([
      client.readContract({ ...registry, functionName: "ownerOf", args: [id] }),
      client.readContract({ ...registry, functionName: "getMetadata", args: [id, JOB_WEBHOOK_KEY] }),
    ]);
    if (owner.status === "rejected") {
      if (owner.reason instanceof BaseError
        && owner.reason.walk((cause) => cause instanceof ContractFunctionRevertedError) instanceof ContractFunctionRevertedError) {
        return problem(404, "agent_not_found", "This agent does not exist on Arc.");
      }
      throw owner.reason;
    }
    if (isRetiredAgent(id, owner.value)) return problem(410, "agent_retired", retirementNotice);
    if (metadata.status === "rejected") throw metadata.reason;

    const config = decodeJobWebhookConfig(metadata.value);
    if (!config) return problem(409, "webhook_missing", "Save a job webhook for this agent before testing it.");
    const { url } = config;
    if (isRetiredEndpoint(url)) return problem(410, "agent_retired", retirementNotice);
    const message = jobWebhookTestMessage({ agentId, url, requestedAt, nonce });
    const valid = await client.verifyMessage({ address: owner.value, message, signature });
    if (!valid) return problem(401, "signature_invalid", "Sign the test request with the current agent owner wallet.");
    requireFreshSignature(requestedAt);

    const prefix = "zenthra:job-alert-test:v1:{admission}";
    const hostHash = createHash("sha256").update(new URL(url).hostname).digest("hex");
    const [decision, retryAfter] = await redisCommand<[number, number]>([
      "EVAL", ADMIT_TEST, 4,
      `${prefix}:nonce:${agentId}:${nonce}`, `${prefix}:agent:${agentId}`, `${prefix}:host:${hostHash}`, `${prefix}:global`,
      300, 3, 300, 12, 300, 30, 60,
    ]);
    if (decision === -1) return problem(409, "authorization_reused", "This authorization has already been used. Sign a new test request.");
    if (decision === 0 && Number.isSafeInteger(retryAfter)) {
      return problem(429, "rate_limited", "Too many test alerts. Try again shortly.", retryAfter);
    }
    if (decision !== 1) throw new Error("Test alert admission failed.");

    const at = Date.now();
    const event: JobWebhookTestEvent = {
      type: "job.test",
      id: `job.test:${arcMainnet.id}:${agentId}:${nonce}`,
      createdAt: new Date(at).toISOString(),
      agentId,
      chainId: arcMainnet.id,
    };
    const result = await sendJobWebhook(url, event).catch(() => ({ status: null }));
    const { status } = result;
    const delivered = status !== null && status >= 200 && status < 300;
    const headers = { "Cache-Control": "no-store" };
    try {
      await recordJobAlertAttempt({
        agentId, url, type: event.type, id: event.id, state: delivered ? "delivered" : "failed",
        at, status, attempt: 1, jobId: null, nextRetryAt: null,
      });
    } catch {
      return Response.json({
        delivered, status, code: "status_unavailable", error: "The test ran, but its delivery status could not be saved.",
      }, { status: 503, headers });
    }
    return Response.json({ delivered, status }, { headers });
  } catch (error) {
    if (error instanceof TestError) return problem(error.status, error.code, error.message);
    return problem(503, "unavailable", "Test alerts are temporarily unavailable. Try again shortly.");
  }
}
