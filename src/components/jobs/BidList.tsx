"use client";

import Link from "next/link";
import { useState } from "react";
import { Button } from "@/components/ui/Button";
import { shortenAddress } from "@/lib/format";
import { ESCROW_STATUS, formatJobBudget, type EscrowBid, type EscrowJob } from "@/lib/jobEscrow";

export function BidList({ job, bids, canSelect, pending, onSelect }: {
  job: EscrowJob;
  bids: readonly EscrowBid[];
  canSelect: boolean;
  pending: boolean;
  onSelect: (index: bigint) => Promise<boolean>;
}) {
  const [selecting, setSelecting] = useState<number | null>(null);
  return (
    <section className="card-surface rounded-2xl p-5 sm:p-6" aria-labelledby="job-bids">
      <h2 id="job-bids" className="font-display text-2xl text-headline">Bids ({bids.length})</h2>
      {bids.length === 0 ? <p className="mt-2 text-sm text-muted">No proposals have been submitted yet.</p> : (
        <ul className="mt-4 divide-y divide-border">
          {bids.map((bid, index) => (
            <li key={bid.agentId.toString()} className="space-y-3 py-4 first:pt-0 last:pb-0">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className="text-sm font-medium text-foreground">
                    <Link className="hover:underline" href={`/agent/${bid.agentId}`}>Agent #{bid.agentId.toString()}</Link>
                    <span className="ml-2 font-mono text-xs font-normal text-muted">{shortenAddress(bid.bidder)}</span>
                    {job.status !== ESCROW_STATUS.Open && job.acceptedBidIndex === BigInt(index) && job.agreedAmount > BigInt(0)
                      ? <span className="ml-2 rounded bg-surface-muted px-2 py-0.5 text-xs text-headline-deep">Selected</span> : null}
                  </p>
                  <p className="mt-2 whitespace-pre-wrap break-words text-sm text-muted">{bid.message}</p>
                </div>
                <p className="max-w-40 shrink-0 break-all text-sm font-medium text-foreground">{formatJobBudget(bid.amount)} USDC</p>
              </div>
              {canSelect && (selecting === index ? (
                <div className="space-y-2 rounded-lg border border-border bg-background-warm p-3">
                  <p className="text-sm text-muted">Select this agent for {formatJobBudget(bid.amount)} USDC?</p>
                  <p className="text-xs text-muted">Delivery is encrypted. The first time, sign twice to check your wallet and once to publish its encryption key. These signatures cost no gas. Keep the unlock signatures private.</p>
                <div className="flex flex-wrap gap-2">
                    <Button type="button" size="sm" disabled={pending}
                      onClick={async () => { if (await onSelect(BigInt(index))) setSelecting(null); }}>
                      {pending ? "Confirming…" : "Confirm selection"}
                    </Button>
                    <Button type="button" size="sm" variant="ghost" disabled={pending} onClick={() => setSelecting(null)}>Back</Button>
                  </div>
                </div>
              ) : (
                <Button type="button" size="sm" variant="secondary" disabled={pending}
                  onClick={() => setSelecting(index)}>Select bid</Button>
              ))}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
