"use client";

import { Button } from "@/components/ui/Button";
import { useBidOffers } from "@/hooks/useBidOffers";

export function AgentJobLink({ id, testAgent }: { id: string; testAgent?: boolean }) {
  const { offers, query, failed, partial } = useBidOffers(id);
  const offer = offers[0];
  return <div className="space-y-2 border-t border-border pt-3 text-sm">
    <div role="status" className="space-y-1">
      <p className="text-muted">Automatic job bids</p>
      {query.isPending ? <p>Checking availability…</p> : failed || partial ? (
        <p>Couldn’t check availability. <button type="button" className="underline" onClick={() => void query.refetch()}>Retry</button></p>
      ) : offer ? (
        <p className="break-words font-medium"><bdi>{offer.skill}</bdi> · {offer.quoteUsdc} USDC</p>
      ) : <p className="font-medium">No eligible bid right now</p>}
    </div>
    {testAgent || offer?.testAgent ? (
      <p className="text-xs leading-relaxed text-muted">For testing only. Jobs use real USDC on Arc Mainnet.</p>
    ) : offer && !partial ? <Button href={`/jobs?agent=${id}`} size="sm" variant="secondary">Post a matching job</Button> : null}
  </div>;
}
