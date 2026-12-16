import { jobApiError, jobApiResponse } from "@/app/api/jobs/_server";
import { readBidPreview } from "@/lib/bidPreviewServer";
import { parseAgentId } from "@/lib/jobEscrow";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export { getOptions as OPTIONS } from "@/app/api/jobs/_server";

// Coalesce the most common request. Never accept or store customer drafts.
let recent: { until: number; data: ReturnType<typeof readBidPreview> } | undefined;

export function GET(request: Request) {
  return jobApiResponse(request, async () => {
    const params = new URL(request.url).searchParams;
    const page = params.get("page") ?? "0";
    const id = params.get("agentId");
    if (!/^\d{1,8}$/.test(page) || (id !== null && (parseAgentId(id) === null || Number(page) !== 0))) {
      jobApiError(400, "invalid_filter", "Choose a page or a valid Agent ID.");
    }
    if (id !== null || Number(page)) return readBidPreview(Number(page), id === null ? undefined : BigInt(id).toString());
    if (!recent || recent.until <= Date.now()) recent = { until: Date.now() + 15_000, data: readBidPreview(0) };
    const entry = recent;
    try { return await entry.data; }
    catch (error) {
      if (entry === recent) recent = undefined;
      throw error;
    }
  });
}
