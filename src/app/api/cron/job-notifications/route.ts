import { authorizeDirectoryCron } from "@/lib/cronAuth";
import { runJobNotificationIndex } from "@/lib/jobNotificationIndex";
import { getJobWebhookPublicKey } from "@/lib/jobWebhookDelivery";
import { HostedRelayError, hostedRelayEnabled, runHostedPolicyRelay } from "@/lib/hostedPolicyRelay.mjs";
import { runChainScoutDelivery } from "@/lib/chainscout/delivery.mjs";
import { runEndpointDeliveries } from "@/lib/execution";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const headers = { "Cache-Control": "no-store" };

async function indexNotifications() {
  if (!getJobWebhookPublicKey()) throw new Error("The notification signing key is unavailable.");
  return runJobNotificationIndex();
}

export async function GET(request: Request) {
  const status = await authorizeDirectoryCron(request, "/api/cron/job-notifications");
  if (status !== 200) {
    return Response.json({ error: status === 401 ? "Unauthorized." : "Job notifications are not configured." }, { status, headers });
  }
  const [notifications, relay, reports, endpoints] = await Promise.allSettled([
    indexNotifications(), runHostedPolicyRelay(undefined), runChainScoutDelivery(undefined), runEndpointDeliveries(),
  ]);
  const result = notifications.status === "fulfilled" ? notifications.value : { indexingFailed: true };
  const failure = relay.status === "rejected" && relay.reason instanceof HostedRelayError ? relay.reason : null;
  const bidding = relay.status === "fulfilled" ? relay.value : {
    enabled: hostedRelayEnabled(), error: "Automatic bidding is temporarily unavailable.",
    stage: failure?.stage ?? "initialize", kind: failure?.kind, providerCode: failure?.providerCode,
  };
  const delivery = reports.status === "fulfilled" ? reports.value : { state: "temporarily-unavailable" };
  const incomplete = relay.status === "rejected" || reports.status === "rejected" || ("indexingFailed" in result && result.indexingFailed);
  const execution = endpoints.status === "fulfilled" ? endpoints.value : { state: "temporarily-unavailable" };
  return Response.json({ ...result, bidding, ...(delivery.state === "disabled" ? {} : { delivery }),
    ...(execution.state === "disabled" ? {} : { execution }) },
    { status: incomplete || endpoints.status === "rejected" ? 503 : 200, headers });
}
