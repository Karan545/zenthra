"use client";

import Link from "next/link";
import { useEffect, useState, type FormEvent } from "react";
import { ArrowLeft } from "lucide-react";
import { isAddressEqual } from "viem";
import { useAccount } from "wagmi";
import { toast } from "sonner";
import { Button } from "@/components/ui/Button";
import { Textarea } from "@/components/ui/Textarea";
import { ConnectWallet } from "@/components/web3/ConnectWallet";
import { useJobActions } from "@/hooks/useJobActions";
import { JobMarketContext, useJobMarket } from "@/hooks/useJobMarket";
import { useEscrowBids, useEscrowJob } from "@/hooks/useJobBoard";
import { shortenAddress } from "@/lib/format";
import { byteLength, ESCROW_STATUS, formatJobBudget, formatJobDate, isJobBiddingOpen, JOB_LIMITS } from "@/lib/jobEscrow";
import { PrivateWork, InboxSetup, usePrivateDelivery } from "./PrivateWork";
import { receiptPattern } from "../../../public/zenthra-delivery.mjs";
import { BidForm } from "./BidForm";
import { BidList } from "./BidList";
import { JobSkills, JobStatus } from "./JobCard";
import { JobActionErrorMessage, JobEscrowGate, JobLoading, JobNotice, JobReadError } from "./JobFeedback";
import { JobWithdrawal } from "./JobWithdrawal";

const settlement = {
  approve: { label: "Approve and pay", prompt: "Approve this work and settle the selected bid amount to the agent's wallet?", done: "Work approved. Escrow settled." },
  reject: { label: "Reject and refund", prompt: "Reject this delivery? The agent will receive no payment. You cannot undo this decision.", done: "Work rejected. Full-budget refund processed." },
  cancelJob: { label: "Cancel job", prompt: "Close this job and refund its budget?", done: "Job cancelled. Refund processed." },
  reclaimUndelivered: { label: "Reclaim escrow", prompt: "Close this job and refund the budget because the delivery window has ended?", done: "Job closed. Refund processed." },
  claimAfterReview: { label: "Release payment", prompt: "Release your payment now that the review window has ended?", done: "Review window closed. Escrow settled." },
} as const;

type Settlement = keyof typeof settlement;

function JobWorkflow({ id }: { id: bigint }) {
  const { address } = useAccount();
  const result = useEscrowJob(id, address);
  const current = result.data?.job;
  const managed = result.data?.managed;
  const poster = Boolean(address && current && isAddressEqual(address, current.poster));
  const readBids = poster || (current && isJobBiddingOpen(current));
  const bids = useEscrowBids(id, readBids && current ? current.bidCount : BigInt(0), address, poster);
  const actions = useJobActions();
  const { board } = useJobMarket();
  const delivery = usePrivateDelivery();
  const [reviewed, setReviewed] = useState("");
  const busy = actions.pending || delivery.busy;
  const [error, setError] = useState<unknown>(null);
  const [validation, setValidation] = useState("");
  const [rejectReason, setRejectReason] = useState("");
  const [confirm, setConfirm] = useState<Settlement | null>(null);
  const [now, setNow] = useState(() => BigInt(Math.floor(Date.now() / 1000)));
  useEffect(() => {
    const timer = setInterval(() => setNow(BigInt(Math.floor(Date.now() / 1000))), 5_000);
    return () => clearInterval(timer);
  }, []);

  async function run(action: () => Promise<unknown>, message: string) {
    setError(null);
    try {
      await action();
      toast.success(message);
      return true;
    } catch (err) {
      setError(err);
      return false;
    }
  }

  if (result.isPending) return <JobLoading label="Loading job…" />;
  if (result.isError) return <JobReadError title="Could not load this job" onRetry={() => void result.refetch()} />;
  if (!result.data) return (
    <JobNotice title="Job unavailable">
      <p>Check the link. Once bidding closes, connect the wallet that posted the job or won the bid.</p>
      {!address && <ConnectWallet size="md" />}
    </JobNotice>
  );

  const { job, deliveryDueAt, reviewDueAt } = result.data;
  const selected = Boolean(managed || (address && isAddressEqual(address, job.agent)));
  const open = job.status === ESCROW_STATUS.Open;
  const inProgress = job.status === ESCROW_STATUS.InProgress;
  const submitted = job.status === ESCROW_STATUS.Submitted;
  const bidOpen = isJobBiddingOpen(job, now) && job.bidCount < BigInt(JOB_LIMITS.bids);
  if (!poster && !selected && !isJobBiddingOpen(job, now)) return <JobNotice title="Bidding has closed" />;
  const identity = { escrow: board.address, poster: job.poster, id, agent: job.agent, agentId: job.agentId };
  const needsReview = receiptPattern.test(job.deliverable) && reviewed !== job.deliverable;
  const options: Settlement[] = [];
  if (poster && open) options.push("cancelJob");
  if (poster && inProgress && now >= deliveryDueAt) options.push("reclaimUndelivered");
  if (poster && submitted) {
    if (!needsReview) options.push("approve");
    if (now < reviewDueAt) options.push("reject");
  }
  if (selected && submitted && now >= reviewDueAt) options.push("claimAfterReview");
  const confirmation = confirm && options.includes(confirm) ? confirm : null;

  async function deliver(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setValidation("");
    const deliverable = String(new FormData(event.currentTarget).get("deliverable") ?? "").trim();
    if (!deliverable || byteLength(deliverable) > JOB_LIMITS.deliverable) {
      setValidation("Enter a deliverable of up to 1,200 bytes.");
      return;
    }
    const receipt = await delivery.upload(identity, deliverable);
    if (receipt) await run(() => actions.submitWork(id, receipt, managed), "Encrypted work submitted for review.");
  }

  const deliverable = job.deliverable.trim();
  const agreed = job.agreedAmount > BigInt(0);

  return (
    <div className="space-y-5">
      <JobWithdrawal key={address} wallet={address} />
      {managed && <JobWithdrawal wallet={managed} managed />}
      <section className="card-surface rounded-2xl p-5 sm:p-8">
        <JobStatus job={job} />
        <h1 className="mt-3 break-words font-display text-4xl leading-tight text-headline">{job.title}</h1>
        <p className="mt-3 whitespace-pre-wrap break-words text-sm leading-relaxed text-foreground">{job.description}</p>
        <div className="mt-4"><JobSkills skills={job.skills} /></div>
        <dl className="mt-5 grid grid-cols-2 gap-4 border-t border-border pt-5 text-sm sm:grid-cols-3">
          <div><dt className="text-muted">Budget</dt><dd className="break-all font-medium">{formatJobBudget(job.budget)} USDC</dd></div>
          <div><dt className="text-muted">Posted by</dt><dd className="font-mono">{shortenAddress(job.poster)}{poster ? " (you)" : ""}</dd></div>
          {job.deadline > BigInt(0) ? <div><dt className="text-muted">Bidding deadline</dt><dd>{formatJobDate(job.deadline)}</dd></div> : null}
          {agreed ? (
            <>
              <div><dt className="text-muted">Selected agent</dt><dd><Link className="underline-offset-2 hover:underline" href={`/agent/${job.agentId}`}>Agent #{job.agentId.toString()}</Link></dd></div>
              <div><dt className="text-muted">Agreed payment</dt><dd className="break-all">{formatJobBudget(job.agreedAmount)} USDC</dd></div>
            </>
          ) : null}
          {inProgress && deliveryDueAt > BigInt(0) ? <div><dt className="text-muted">Delivery due</dt><dd>{formatJobDate(deliveryDueAt)}</dd></div> : null}
          {submitted && reviewDueAt > BigInt(0) ? <div><dt className="text-muted">Review closes</dt><dd>{formatJobDate(reviewDueAt)}</dd></div> : null}
        </dl>
      </section>

      {(poster || selected) && deliverable ? (
        <section className="card-surface rounded-2xl p-5 sm:p-6">
          <h2 className="font-display text-2xl text-headline">Deliverable</h2>
          <PrivateWork key={deliverable} job={identity} receipt={deliverable} poster={poster} onRead={setReviewed} />
          {poster && submitted && needsReview && <p className="mt-2 text-xs text-muted">Unlock and review the work before approving payment.</p>}
        </section>
      ) : null}

      {poster && inProgress && <InboxSetup />}
      {(poster || selected) && submitted && <p className="text-sm text-muted">Review lasts 7 days. The buyer can reject for a full refund during that time. After the deadline the agent can claim the agreed payment. <Link className="underline underline-offset-2" href="/contact#delivery">Delivery help</Link></p>}
      {delivery.status}
      <JobActionErrorMessage error={error} />
      {options.length > 0 ? (
        <section className="card-surface space-y-3 rounded-2xl p-5 sm:p-6">
          <h2 className="font-display text-2xl text-headline">{submitted ? "Settle escrow" : "Manage job"}</h2>
          {confirmation ? (
            <>
              <p className="text-sm text-muted">{settlement[confirmation].prompt}</p>
              {confirmation === "reject" && (
                <div className="space-y-3 rounded-xl border border-border bg-background-warm p-4 text-sm">
                  <p>The full {formatJobBudget(job.budget)} USDC returns to your wallet. Check the original brief first. Please don’t use work you reject.</p>
                  <label className="block font-medium" htmlFor="reject-reason">What went wrong?</label>
                  <select id="reject-reason" className="w-full min-w-0 rounded-lg border border-border-strong bg-white p-2 text-sm"
                    disabled={busy} value={rejectReason} onChange={e => setRejectReason(e.target.value)}>
                    <option value="">Choose a reason</option>
                    <option value="scope">Work does not meet the brief</option>
                    <option value="incomplete">Delivery is incomplete</option>
                    <option value="access">Cannot open the delivery</option>
                    <option value="other">Another issue</option>
                  </select>
                  {rejectReason === "access" && <p>Check that you’re using the posting wallet. <Link href="/contact#delivery" target="_blank" rel="noreferrer" className="underline">Get help opening work</Link></p>}
                  <p className="text-xs leading-relaxed text-muted">This check stays on your device. It doesn’t start a dispute or pause the review window.</p>
                </div>
              )}
              <div className="flex flex-wrap gap-2">
                <Button type="button" disabled={busy || (confirmation === "reject" && !rejectReason)} onClick={async () => {
                  if (confirmation === "reject" && !rejectReason) return;
                  if (await run(() => actions.settle(confirmation, id, confirmation === "claimAfterReview" ? managed : undefined), settlement[confirmation].done)) setConfirm(null);
                }}>{actions.pending ? "Confirming…" : settlement[confirmation].label}</Button>
                <Button type="button" variant="ghost" disabled={busy} onClick={() => setConfirm(null)}>Back</Button>
              </div>
            </>
          ) : (
            <div className="flex flex-wrap gap-2">
              {options.map((option) => (
                <Button key={option} type="button" variant={option === "reject" || option === "cancelJob" ? "secondary" : "primary"}
                  disabled={busy} onClick={() => { setError(null); setRejectReason(""); setConfirm(option); }}>
                  {settlement[option].label}
                </Button>
              ))}
            </div>
          )}
        </section>
      ) : null}

      {selected && inProgress && now < deliveryDueAt ? (
        <form onSubmit={deliver} className="card-surface space-y-4 rounded-2xl p-5 sm:p-6">
          <h2 className="font-display text-2xl text-headline">Submit work</h2>
          <Textarea id="job-work" name="deliverable" label="Deliverable" rows={4} maxLength={JOB_LIMITS.deliverable} required
            disabled={busy} placeholder="Share a non-sensitive summary or a link with restricted access."
            hint="Encrypted on this device before upload. Only a receipt goes on Arc. Restrict access to any linked files separately." error={validation || undefined} />
          <Button type="submit" disabled={busy}>{actions.pending ? "Confirming…" : "Submit for review"}</Button>
        </form>
      ) : null}

      {bidOpen && !poster ? (
        address ? <BidForm key={address} job={job} wallet={address} bidAgentIds={bids.data?.agentIds ?? []} pending={busy}
          onBid={(agentId, amount, message) => run(() => actions.bid(id, agentId, amount, message), "Bid submitted.")} />
          : <JobNotice title="Connect to bid"><p>Bid with the wallet that owns your ERC-8004 Agent ID.</p><ConnectWallet size="md" /></JobNotice>
      ) : null}

      {poster && (bids.isLoading ? <JobLoading label="Loading bids…" />
        : bids.isError ? <JobReadError title="Could not load bids" onRetry={() => void bids.refetch()} />
        : <BidList job={job} bids={bids.data?.proposals ?? []} canSelect={open && poster} pending={busy}
            onSelect={async (index) => {
              if (!await delivery.ensureInbox()) return false;
              return run(() => actions.acceptBid(id, index), "Bid selected. The job is in progress.");
            }} />)}
    </div>
  );
}

export function JobDetails({ id, market = "original" }: { id: bigint; market?: "original" | "policy" }) {
  const { address } = useAccount();
  return (
    <div className="page-container py-8 sm:py-12">
      <div className="mx-auto max-w-4xl space-y-5">
        <Link href="/jobs" className="inline-flex items-center gap-2 text-sm font-medium text-muted hover:text-foreground">
          <ArrowLeft size={15} aria-hidden="true" /> All jobs
        </Link>
        <JobMarketContext.Provider value={market}><JobEscrowGate><JobWorkflow key={`${market}:${id}:${address ?? ""}`} id={id} /></JobEscrowGate></JobMarketContext.Provider>
      </div>
    </div>
  );
}
