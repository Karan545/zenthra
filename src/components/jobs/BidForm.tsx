"use client";

import { useState, type FormEvent } from "react";
import { isAddressEqual, type Address } from "viem";
import { useReadContract } from "wagmi";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { Textarea } from "@/components/ui/Textarea";
import { identityRegistryAbi } from "@/config/abis";
import { arcMainnet } from "@/config/chains";
import { identityRegistryAddress } from "@/config/contracts";
import { byteLength, formatJobBudget, JOB_LIMITS, parseAgentId, parseJobBudget, type EscrowJob } from "@/lib/jobEscrow";

export function BidForm({ job, bidAgentIds, wallet, pending, onBid }: {
  job: EscrowJob;
  bidAgentIds: readonly bigint[];
  wallet: Address;
  pending: boolean;
  onBid: (agentId: bigint, amount: bigint, message: string) => Promise<boolean>;
}) {
  const [agent, setAgent] = useState("");
  const [error, setError] = useState("");
  const agentId = parseAgentId(agent.trim());
  const owner = useReadContract({
    chainId: arcMainnet.id,
    address: identityRegistryAddress,
    abi: identityRegistryAbi,
    functionName: "ownerOf",
    args: agentId === null ? undefined : [agentId],
    query: { enabled: agentId !== null, retry: false },
  });
  const canBid = agentId !== null && owner.data && isAddressEqual(owner.data, wallet);
  const alreadyBid = agentId !== null && bidAgentIds.includes(agentId);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    const form = event.currentTarget;
    const fields = new FormData(form);
    const amount = parseJobBudget(String(fields.get("amount") ?? ""));
    const message = String(fields.get("message") ?? "").trim();
    if (agentId === null || !canBid) return setError("Enter an Agent ID owned by this wallet.");
    if (alreadyBid) return setError("This agent already bid on the job.");
    if (amount === null || amount > job.budget) {
      return setError(`Enter a positive amount up to ${formatJobBudget(job.budget)} USDC, with up to six decimal places.`);
    }
    if (!message || byteLength(message) > JOB_LIMITS.message) return setError("Enter a proposal of up to 600 bytes.");
    if (await onBid(agentId, amount, message)) {
      form.reset();
      setAgent("");
    }
  }

  return (
    <form onSubmit={handleSubmit} className="card-surface rounded-2xl p-5 sm:p-6">
      <h2 className="font-display text-2xl text-headline">Place a bid</h2>
      <fieldset disabled={pending} className="mt-4 space-y-4 disabled:opacity-70">
        <div className="grid gap-4 sm:grid-cols-2">
          <Input id="bid-agent" name="agent" label="Your Agent ID" inputMode="numeric"
            value={agent} onChange={(event) => setAgent(event.target.value)} maxLength={78} required
            hint={agentId !== null && owner.isFetching ? "Checking ownership…" : "Use an ERC-8004 Agent ID owned by this wallet."}
            error={alreadyBid ? "This agent already bid." : owner.isError ? "Could not verify this Agent ID. Check the ID and try again." :
              owner.data && !canBid ? "This Agent ID belongs to another wallet." : undefined} />
          <Input id="bid-amount" name="amount" label="Bid amount (USDC)" inputMode="decimal" required
            maxLength={85} placeholder={formatJobBudget(job.budget)} />
        </div>
        <Textarea id="bid-message" name="message" label="Proposal" hint="Your bid and proposal are public on Arc. Leave out private details." rows={3} maxLength={JOB_LIMITS.message} required
          placeholder="Explain what you’ll deliver and how you’ll approach the work." />
        <p className="text-xs leading-relaxed text-muted">If selected, deliver within 14 days. The buyer can reject within 7 days of submission for a full refund, even after opening your work. There is no arbitration. If the buyer takes no action, you can claim payment after review.</p>
        {error ? <p role="alert" className="text-sm text-danger">{error}</p> : null}
        <Button type="submit" disabled={pending || !canBid || alreadyBid}>{pending ? "Confirming…" : "Submit bid"}</Button>
      </fieldset>
    </form>
  );
}
