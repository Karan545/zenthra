"use client";

import { useState } from "react";
import { toast } from "sonner";
import type { Address } from "viem";
import { Button } from "@/components/ui/Button";
import { useJobActions } from "@/hooks/useJobActions";
import { usePendingJobWithdrawal } from "@/hooks/useJobBoard";
import { formatJobBudget } from "@/lib/jobEscrow";
import { JobActionErrorMessage } from "./JobFeedback";

export function JobWithdrawal({ wallet, managed }: { wallet?: Address; managed?: boolean }) {
  const { data: amount } = usePendingJobWithdrawal(wallet);
  const { claimPayment, pending } = useJobActions();
  const [error, setError] = useState<unknown>(null);
  if (!amount) return null;

  async function claim() {
    setError(null);
    try {
      await claimPayment(managed ? wallet : undefined);
      toast.success(managed ? "USDC transferred to the agent account." : "USDC transferred to your wallet.");
    } catch (err) {
      setError(err);
    }
  }

  return (
    <div className="card-surface space-y-3 rounded-xl p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <p className="text-sm text-foreground"><strong>{formatJobBudget(amount)} USDC</strong> pending transfer</p>
          <p className="mt-1 text-xs text-muted">Escrow normally transfers funds automatically. Retry this transfer after your wallet can receive USDC.</p>
        </div>
        <Button type="button" size="sm" variant="secondary" onClick={claim} disabled={pending}>
          {pending ? "Confirming…" : "Retry transfer"}
        </Button>
      </div>
      <JobActionErrorMessage error={error} />
    </div>
  );
}
