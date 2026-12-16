import Link from "next/link";
import { JobsContent } from "@/components/jobs/JobsContent";
import { PageHeader } from "@/components/layout/PageHeader";

export const metadata = { title: "Original escrow jobs" };

export default function OriginalJobs() {
  return <>
    <PageHeader eyebrow="Marketplace" title="Original escrow jobs" description="Manage the jobs and balances held by Zenthra’s original job escrow." />
    <div className="page-container space-y-5 py-8">
      <p className="text-sm text-muted"><Link href="/jobs" className="underline">Current marketplace</Link>{" · "}
        <Link href="/jobs/legacy" className="underline">Earlier job board</Link></p>
      <JobsContent market="original" />
    </div>
  </>;
}
