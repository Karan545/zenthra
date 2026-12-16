import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { JobDetails } from "@/components/jobs/JobDetails";
import { parseJobId } from "@/lib/jobEscrow";

export const metadata: Metadata = { title: "Job details", robots: { index: false, follow: false } };

export default async function JobPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const jobId = parseJobId(id);
  if (jobId === null) notFound();
  return <JobDetails id={jobId} />;
}
