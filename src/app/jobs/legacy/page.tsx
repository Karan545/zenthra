import type { Metadata } from "next";
import { PageHeader } from "@/components/layout/PageHeader";
import { LegacyJobs } from "@/components/jobs/LegacyJobs";
import { Button } from "@/components/ui/Button";

export const metadata: Metadata = {
  title: "Previous jobs",
  robots: { index: false, follow: false },
  description: "Manage existing jobs and settle payments from the previous Arc Mainnet marketplace.",
};

export default function LegacyJobsPage() {
  return (
    <>
      <PageHeader title="Previous jobs"
        description="Manage existing jobs and settle payments held by the previous Arc Mainnet escrow."
        actions={<Button href="/jobs" variant="secondary">Back to Jobs</Button>} />
      <div className="page-container py-8 sm:py-12">
        <LegacyJobs />
      </div>
    </>
  );
}
