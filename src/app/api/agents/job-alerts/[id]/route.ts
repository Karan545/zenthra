import { BaseError, ContractFunctionRevertedError, createPublicClient, http } from "viem";
import { identityRegistryAbi } from "@/config/abis/identityRegistry";
import { arcMainnet } from "@/config/chains";
import { identityRegistryAddress } from "@/config/contracts";
import { parseAgentId } from "@/lib/jobEscrow";
import { decodeJobWebhookConfig, JOB_WEBHOOK_KEY } from "@/lib/jobNotifications";
import { getJobAlertStatus } from "@/lib/jobNotificationStatus";
import { consumeRateLimit } from "@/lib/rateLimit";
import { isRetiredAgent, retirementNotice } from "@/lib/retiredAgents";

export const runtime = "nodejs";

const REGISTRY = { address: identityRegistryAddress, abi: identityRegistryAbi } as const;
const HEADERS = { "Cache-Control": "no-store" };
const client = createPublicClient({
  chain: arcMainnet,
  transport: http(arcMainnet.rpcUrls.default.http[0], { timeout: 5_000, retryCount: 0 }),
});

function failure(status: number, code: string, message: string, retryAfter?: number) {
  const headers = new Headers(HEADERS);
  if (retryAfter !== undefined) headers.set("Retry-After", String(retryAfter));
  return Response.json({ error: { code, message } }, { status, headers });
}

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const agentId = parseAgentId((await params).id);
  if (agentId === null) return failure(400, "invalid_agent_id", "Enter a valid agent ID.");
  if (isRetiredAgent(agentId)) return failure(410, "agent_retired", retirementNotice);

  try {
    const rate = await consumeRateLimit(request, { namespace: "agent-job-alert-status", limit: 60, windowSeconds: 60 });
    if (!rate.allowed) return failure(429, "rate_limited", "Too many job alert requests. Try again shortly.", rate.retryAfter);

    const [owner, metadata] = await Promise.allSettled([
      client.readContract({ ...REGISTRY, functionName: "ownerOf", args: [agentId] }),
      client.readContract({ ...REGISTRY, functionName: "getMetadata", args: [agentId, JOB_WEBHOOK_KEY] }),
    ]);
    if (owner.status === "rejected") {
      if (owner.reason instanceof BaseError
        && owner.reason.walk((cause) => cause instanceof ContractFunctionRevertedError) instanceof ContractFunctionRevertedError) {
        return failure(404, "agent_not_found", "This agent ID has not been registered.");
      }
      throw owner.reason;
    }
    if (isRetiredAgent(agentId, owner.value)) return failure(410, "agent_retired", retirementNotice);
    if (metadata.status === "rejected") throw metadata.reason;

    const config = decodeJobWebhookConfig(metadata.value);
    const status = await getJobAlertStatus(agentId.toString(), config?.url ?? null);
    // Delivery diagnostics must not form a public index of an agent's jobs.
    const attempts = status.attempts.map((row, index) => ({
      ...row, id: String(index), jobId: null,
    }));
    return Response.json({ ...status, attempts }, { headers: HEADERS });
  } catch {
    return failure(503, "service_unavailable", "Job alert status is temporarily unavailable. Try again shortly.");
  }
}
