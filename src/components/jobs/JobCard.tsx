import Link from "next/link";
import { useJobMarket } from "@/hooks/useJobMarket";
import { Clock } from "lucide-react";
import { ESCROW_STATUS, formatJobBudget, formatJobDate, isJobBiddingOpen, type EscrowJob } from "@/lib/jobEscrow";

const statusLabels: Record<number, string> = {
  [ESCROW_STATUS.Open]: "Open",
  [ESCROW_STATUS.InProgress]: "In Progress",
  [ESCROW_STATUS.Submitted]: "Submitted",
  [ESCROW_STATUS.Completed]: "Completed",
  [ESCROW_STATUS.Rejected]: "Rejected",
  [ESCROW_STATUS.Cancelled]: "Cancelled",
};

export function JobStatus({ job }: { job: EscrowJob }) {
  const label = job.status === ESCROW_STATUS.Open && !isJobBiddingOpen(job) ? "Bidding closed" : statusLabels[job.status];
  return (
    <span className="inline-flex rounded-full border border-border bg-surface-muted px-2.5 py-0.5 text-xs font-medium text-headline-deep">
      {label ?? "Unknown status"}
    </span>
  );
}

export function JobSkills({ skills }: { skills: readonly string[] }) {
  if (skills.length === 0) return null;
  return (
    <ul aria-label="Skills" className="flex flex-wrap gap-1.5">
      {[...new Set(skills)].map((skill) => (
        <li key={skill} className="break-all rounded-md border border-border px-2 py-0.5 text-xs text-muted">{skill}</li>
      ))}
    </ul>
  );
}

export function JobCard({ job }: { job: EscrowJob }) {
  const { detailsBase } = useJobMarket();
  return (
    <article className="card-surface rounded-2xl p-5 transition-colors hover:border-border-strong sm:p-6">
      <div className="flex flex-col gap-4 sm:flex-row sm:justify-between">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <JobStatus job={job} />
            {job.deadline > BigInt(0) ? (
              <span className="flex items-center gap-1 text-xs text-muted">
                <Clock size={13} aria-hidden="true" /> {formatJobDate(job.deadline)}
              </span>
            ) : null}
          </div>
          <h2 className="mt-2.5 break-words text-lg font-semibold text-foreground">
            <Link href={`${detailsBase}/${job.id}`} className="hover:underline underline-offset-4">{job.title}</Link>
          </h2>
          <p className="mt-1 line-clamp-2 break-words text-sm leading-relaxed text-muted">{job.description}</p>
        </div>
        <div className="shrink-0 sm:text-right">
          <p className="text-xs text-muted">Budget</p>
          <p className="max-w-52 break-all font-display text-2xl tabular-nums text-headline">
            {formatJobBudget(job.budget)} <span className="font-sans text-xs text-muted">USDC</span>
          </p>
          <p className="mt-1 text-xs text-muted">{job.bidCount.toString()} {job.bidCount === BigInt(1) ? "bid" : "bids"}</p>
        </div>
      </div>
      {job.skills.length > 0 ? <div className="mt-4"><JobSkills skills={job.skills.slice(0, 5)} /></div> : null}
    </article>
  );
}
