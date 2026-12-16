import { after } from "next/server";
import { TransactionReceiptNotFoundError, type Hex } from "viem";
import { hostedRelayEnabled, postedPolicyJob, runHostedPolicyRelay } from "@/lib/hostedPolicyRelay.mjs";
import { consumeRateLimit } from "@/lib/rateLimit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function POST(request: Request) {
  const headers = { "Cache-Control": "no-store" };
  if (!hostedRelayEnabled()) return Response.json({ error: "Hosted bidding is disabled." }, { status: 404, headers });
  const hash = new URL(request.url).searchParams.get("transactionHash");
  if (!hash || !/^0x[0-9a-f]{64}$/i.test(hash)) return Response.json({ error: "Provide the job creation transaction hash." }, { status: 400, headers });
  try {
    const rate = await consumeRateLimit(request, { namespace: "wake-policy-relay", limit: 12, windowSeconds: 60 });
    if (!rate.allowed) return Response.json({ error: "Try again shortly." }, { status: 429, headers: { ...headers, "Retry-After": String(rate.retryAfter) } });
    if (!await postedPolicyJob(hash as Hex)) return Response.json({ error: "This transaction did not post a job on the automatic bidding market." }, { status: 422, headers });
    const shared = await consumeRateLimit(request, { namespace: "wake-policy-scan", identity: "market", limit: 1, windowSeconds: 4 });
    if (shared.allowed) after(async () => {
      try { await runHostedPolicyRelay(hash); }
      catch { console.warn("Automatic bidding will retry on the next scheduled scan."); }
    });
    return Response.json({ queued: true }, { status: 202, headers });
  } catch (error) {
    if (error instanceof TransactionReceiptNotFoundError) return Response.json({ error: "The job transaction has not confirmed yet." }, { status: 404, headers });
    return Response.json({ error: "Job detection is temporarily unavailable. Try again shortly." }, { status: 503, headers });
  }
}
