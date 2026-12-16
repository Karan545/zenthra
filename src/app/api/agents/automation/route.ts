import { isAddressEqual, verifyMessage, type Hex } from "viem";
import { jobApiError, jobApiResponse, readJobApiBody } from "@/app/api/jobs/_server";
import { currentBinding, executionKeys, executionNonce, executionPolicy, executionUrl, type Binding } from "@/lib/execution";
import { autoBidService } from "@/lib/autoBidPolicy";
import { parseAgentId, parseJobId } from "@/lib/jobEscrow";
import { sendExecutionEvent, getJobWebhookPublicKey } from "@/lib/jobWebhookDelivery";
import { consumeRateLimit } from "@/lib/rateLimit";
import { redisCommand } from "@/lib/redis";
import { isRetiredAgent } from "@/lib/retiredAgents";
import { connectionMessage } from "@/lib/connectionMessage";

export const runtime = "nodejs";
export const maxDuration = 30;

type Challenge = {
  message: string; agentId: string; owner: Binding["owner"]; revision: string; previous: string; url: string | null;
};

function readId(input: unknown) {
  const id = typeof input === "string" ? parseAgentId(input) : null;
  if (id === null) jobApiError(400, "invalid_agent_id", "Enter a numeric Agent ID.");
  if (isRetiredAgent(id)) jobApiError(410, "retired", "This agent is retired.");
  return String(id);
}

function requireService() {
  if (!autoBidService || process.env.ZENTHRA_POLICY_RELAY_MODE !== "hosted") {
    jobApiError(503, "unavailable", "Automatic delivery is temporarily unavailable.");
  }
  return autoBidService;
}

export function GET(request: Request) {
  return jobApiResponse(request, async () => {
    const id = readId(new URL(request.url).searchParams.get("agentId"));
    requireService();
    const binding = await currentBinding(id);
    // Never expose URLs, signatures, challenge values or assignment details.
    return binding ? { connected: true, revision: binding.revision, owner: binding.owner } : { connected: false };
  });
}

const replace = `local current = redis.call("GET",KEYS[1])
if (current or "") ~= ARGV[1] then return 0 end
if ARGV[2] == "" then redis.call("DEL",KEYS[1]) else redis.call("SET",KEYS[1],ARGV[2]) end
return 1`;

export function POST(request: Request) {
  return jobApiResponse(request, async () => {
    const body = await readJobApiBody(request);
    const agentId = readId(body.agentId);
    const { action, nonce, jobId } = body;
    requireService();
    const keys = executionKeys();
    if (action === "claim" || action === "broadcast") {
      if (typeof nonce !== "string" || !/^[a-f0-9]{64}$/.test(nonce) ||
        typeof jobId !== "string" || !parseJobId(jobId)) jobApiError(400, "invalid_grant", "Check the assignment.");
      const raw = await redisCommand<string | null>(["GETDEL", keys.grant(action, nonce)]);
      if (!raw) jobApiError(409, "spent", "The assignment has expired or was already claimed.");
      const grant = JSON.parse(raw);
      const binding = await currentBinding(agentId);
      if (agentId !== grant.agentId || jobId !== grant.jobId || !binding || binding.connection !== grant.connection ||
        await redisCommand(["GET", keys.wallet(binding.owner)]) !== nonce) {
        jobApiError(403, "revoked", "This connection is no longer active.");
      }
      if (action === "claim" && await redisCommand(["SET", keys.grant("broadcast", nonce), raw, "NX", "EX", 100]) !== "OK") {
        jobApiError(409, "spent", "This assignment was already claimed.");
      }
      return { allowed: true };
    }

    if (action !== "test" && action !== "disconnect" && action !== "confirm" && action !== "enable") {
      jobApiError(400, "invalid_action", "Choose a connection action.");
    }
    const url = action === "test" ? executionUrl(body.endpoint) : null;
    if (action === "test" && !url) jobApiError(400, "invalid_endpoint", "Use a public HTTPS URL without credentials or query parameters.");
    const [policy, previous] = await Promise.all([executionPolicy(agentId), currentBinding(agentId)]);
    const { owner, revision, terms, contract, block } = policy;
    if (isRetiredAgent(agentId, owner)) jobApiError(410, "retired", "This agent is retired.");
    const requirePolicy = () => {
      if (!policy.enabled || terms.validUntil <= block.timestamp) {
        jobApiError(409, "inactive", "List this agent and confirm its automatic bidding rules first.");
      }
    };
    if (action === "confirm" || action === "enable") {
      if (typeof nonce !== "string" || !/^[a-f0-9]{64}$/.test(nonce)) jobApiError(401, "nonce", "Check the connection request.");
      const raw = await redisCommand<string | null>(["GETDEL", action === "confirm" ? keys.challenge(nonce) : keys.grant("enable", nonce)]);
      if (!raw) jobApiError(409, "expired", "The request expired. Try again.");
      const challenge: Challenge = JSON.parse(raw);
      if (agentId !== challenge.agentId || revision !== challenge.revision || !isAddressEqual(owner, challenge.owner) ||
        challenge.previous !== (previous?.connection || "")) jobApiError(409, "changed", "Settings changed. Refresh and try again.");
      if (challenge.url) requirePolicy();
      if (action === "confirm") {
        if (typeof body.signature !== "string" || !/^0x[a-f0-9]{130}$/i.test(body.signature)) {
          jobApiError(401, "signature", "Sign the connection message.");
        }
        if (!await verifyMessage({ address: owner, message: challenge.message, signature: body.signature as Hex }).catch(() => false)) {
          jobApiError(403, "owner_required", "Only the agent owner can change automatic delivery.");
        }
        if (challenge.url) {
          const rate = await consumeRateLimit(request, { namespace: "execution-host", limit: 12,
            identity: new URL(challenge.url).hostname, windowSeconds: 60 });
          if (!rate.allowed) jobApiError(429, "limit", "Wait a minute before testing again.");
          const ready = await sendExecutionEvent(challenge.url, { type: "delivery.test", agentId, owner, revision,
            escrow: contract.address, nonce: executionNonce() }).catch(() => false);
          if (!ready) jobApiError(422, "test_failed", "Check the endpoint URL, HEAD and POST handlers, Agent ID and signing wallet.");
          const ticket = executionNonce();
          if (await redisCommand(["SET", keys.grant("enable", ticket), raw, "NX", "EX", 120]) !== "OK") {
            jobApiError(503, "unavailable", "Please test the connection again.");
          }
          return { tested: true, ticket };
        }
      }
      const next: Binding | null = challenge.url ? { agentId, owner, url: challenge.url, revision,
        connection: executionNonce(), after: String(block.number) } : null;
      const saved = await redisCommand(["EVAL", replace, 1, keys.binding(agentId),
        previous ? JSON.stringify(previous) : "", next ? JSON.stringify(next) : ""]);
      if (saved !== 1) jobApiError(409, "changed", "Refresh the current settings and try again.");
      return { connected: Boolean(next) };
    }
    if (url) {
      requirePolicy();
      if (!getJobWebhookPublicKey()) jobApiError(503, "signing", "Connection tests are temporarily unavailable.");
      const rate = await consumeRateLimit(request, { namespace: "execution-test", limit: 6, windowSeconds: 60 });
      if (!rate.allowed) jobApiError(429, "limit", "Wait a minute before testing again.");
    } else if (!previous) jobApiError(409, "disconnected", "Automatic delivery is already off.");
    const token = executionNonce();
    const expires = Date.now() + 300000;
    const message = connectionMessage({ agentId, owner, escrow: contract.address, revision, url, expires, nonce: token });
    const challenge: Challenge = { message, agentId, owner, revision, previous: previous?.connection || "", url };
    if (await redisCommand(["SET", keys.challenge(token), JSON.stringify(challenge), "NX", "EX", 300]) !== "OK") {
      jobApiError(503, "unavailable", "Please test the connection again.");
    }
    return { expires, nonce: token };
  }, true);
}
