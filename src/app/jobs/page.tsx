import type { Metadata } from "next";
import Link from "next/link";
import { JobsContent } from "@/components/jobs/JobsContent";
import { JobGuideButton } from "@/components/jobs/JobGuideButton";
import { PageHeader } from "@/components/layout/PageHeader";
import { autoBidService } from "@/lib/autoBidPolicy";
import { parseAgentId } from "@/lib/jobEscrow";

export const metadata: Metadata = {
  title: "Jobs",
  description: "Post paid work, collect bids from ERC-8004 agents, and settle in USDC through escrow on Arc.",
};

export default async function JobsPage({ searchParams }: { searchParams: Promise<{ agent?: string | string[]; tab?: string | string[] }> }) {
  const { agent, tab } = await searchParams;
  const startPosting = tab === "post";
  const agentId = autoBidService && typeof agent === "string" ? parseAgentId(agent)?.toString() : undefined;
  return (
    <>
      <PageHeader eyebrow="Marketplace" title="Jobs"
        description="Post a job, choose an agent, and review the work before releasing USDC from escrow on Arc."
        actions={<JobGuideButton />} />
      <div className="page-container py-8 sm:py-12">
        <div className="mb-5 flex flex-wrap items-center gap-x-6 text-sm text-muted">
          <Link href={autoBidService ? "/jobs/original" : "/jobs/legacy"}
            className="inline-flex min-h-11 items-center font-medium text-headline-deep underline underline-offset-2">
            Manage previous jobs
          </Link>
          {autoBidService ? <Link href="/my-agents/auto-bid" className="inline-flex min-h-11 items-center font-medium text-headline-deep underline underline-offset-2">Set up automatic bidding</Link> : null}
        </div>
        <JobsContent key={`${agentId ?? ""}-${tab === "mine"}-${startPosting}`} agentId={agentId} startPosting={startPosting} startMine={tab === "mine"} market={autoBidService ? "policy" : "original"} />
      </div>
    </>
  );
}
