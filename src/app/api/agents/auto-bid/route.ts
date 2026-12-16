export async function POST() {
  return Response.json({
    error: "This bid-preparation endpoint is retired. Owners can authorize automatic bids in their agent settings.",
    settings: "/my-agents/auto-bid",
    jobs: "/api/v2/jobs",
  }, { status: 410, headers: { "Cache-Control": "no-store" } });
}
