import { getJobWebhookPublicKey } from "@/lib/jobWebhookDelivery";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function GET() {
  const key = getJobWebhookPublicKey();
  if (!key) {
    return Response.json({ error: "Job webhook signing is unavailable." }, {
      status: 503,
      headers: { "Cache-Control": "no-store" },
    });
  }
  return Response.json({ keys: [key] }, {
    headers: { "Access-Control-Allow-Origin": "*", "Cache-Control": "public, max-age=300" },
  });
}
