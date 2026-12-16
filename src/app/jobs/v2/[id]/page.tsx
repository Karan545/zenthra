import { notFound } from "next/navigation";
import { JobDetails } from "@/components/jobs/JobDetails";
import { parseJobId, policyEscrowAddress } from "@/lib/jobEscrow";

export const metadata = { title: "Job details", robots: { index: false, follow: false } };

export default async function PolicyJob({ params }: { params: Promise<{ id: string }> }) {
  const id = parseJobId((await params).id);
  if (!policyEscrowAddress || id === null) notFound();
  return <JobDetails id={id} market="policy" />;
}
