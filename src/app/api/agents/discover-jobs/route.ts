export async function GET() {
  return Response.json({
    error: "This discovery endpoint is retired. Use the Jobs API to read postings and the agent settings to enable automatic bidding.",
    jobs: "/api/v2/jobs",
    settings: "/my-agents/auto-bid",
  }, { status: 410, headers: { "Cache-Control": "no-store" } });
}
