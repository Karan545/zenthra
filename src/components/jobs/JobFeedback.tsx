"use client";

import Link from "next/link";
import { Loader2 } from "lucide-react";
import { type ReactNode } from "react";
import { Button } from "@/components/ui/Button";
import { useJobEscrowAvailability } from "@/hooks/useJobBoard";
import { invalidEscrowAddress } from "@/lib/jobEscrow";
import { useJobMarket } from "@/hooks/useJobMarket";
import { JobTransactionPending, jobActionMessage } from "@/hooks/useJobActions";
import { arcMainnet } from "@/config/chains";

export function JobNotice({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="card-surface rounded-2xl px-5 py-10 text-center sm:px-8">
      <h2 className="font-display text-2xl text-headline">{title}</h2>
      {children ? <div className="mx-auto mt-2 max-w-md space-y-4 text-sm text-muted">{children}</div> : null}
    </div>
  );
}

export function JobLoading({ label }: { label: string }) {
  return (
    <div role="status" className="flex items-center justify-center gap-2 py-10 text-sm text-muted">
      <Loader2 size={16} aria-hidden="true" className="motion-safe:animate-spin" />
      {label}
    </div>
  );
}

export function JobReadError({ title, onRetry }: { title: string; onRetry: () => void }) {
  return (
    <JobNotice title={title}>
      <p>Check your connection and try again.</p>
      <Button type="button" size="sm" variant="secondary" onClick={onRetry}>Retry</Button>
    </JobNotice>
  );
}

export function JobEscrowGate({ children }: { children: ReactNode }) {
  const { address: jobEscrowAddress, version } = useJobMarket();
  const availability = useJobEscrowAvailability();
  if (version === "original" && invalidEscrowAddress) {
    return <JobNotice title="Jobs are temporarily unavailable"><p>The marketplace configuration could not be verified.</p></JobNotice>;
  }
  if (!jobEscrowAddress) {
    return (
      <JobNotice title="Jobs are awaiting launch">
        <p>The marketplace will open once its escrow contract is deployed on Arc Mainnet.</p>
        <Button href="/directory" variant="secondary" size="sm">Browse agents</Button>
      </JobNotice>
    );
  }
  if (availability.isPending) return <JobLoading label="Connecting to the marketplace…" />;
  if (availability.isError || !availability.data) {
    return <JobReadError title="Could not verify the marketplace" onRetry={() => void availability.refetch()} />;
  }
  return children;
}

export function JobActionErrorMessage({ error }: { error: unknown }) {
  if (!error) return null;
  return (
    <div role="alert" className="rounded-lg border border-danger/20 bg-danger/5 px-3 py-2 text-sm text-danger">
      {jobActionMessage(error)}
      <Link href="/contact#payment" target="_blank" rel="noreferrer" className="ml-2 underline underline-offset-2">Payment help</Link>
      {error instanceof JobTransactionPending ? (
        <a className="ml-2 underline underline-offset-2" href={`${arcMainnet.blockExplorers.default.url}/tx/${error.hash}`}
          target="_blank" rel="noreferrer">View transaction</a>
      ) : null}
    </div>
  );
}
