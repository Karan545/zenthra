"use client";

import { useRef, useState, type FormEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useAccount, useConfig, useSendTransaction, useSwitchChain } from "wagmi";
import { getAccount } from "wagmi/actions";
import { encodeFunctionData, isAddressEqual, zeroAddress, type Address, type Hex } from "viem";
import { Button } from "@/components/ui/Button";
import { Textarea } from "@/components/ui/Textarea";
import { ConnectWallet } from "@/components/web3/ConnectWallet";
import { legacyJobsAbi, legacyJobsAddress, type LegacyBid, type LegacyJob } from "@/config/abis/legacyJobs";
import { arcMainnet } from "@/config/chains";
import { usdcAddress } from "@/config/contracts";
import { getArcPublicClient } from "@/lib/arcClient";
import { checkJobPage } from "@/lib/jobPageAccess";
import { explorerTxUrl, shortenAddress } from "@/lib/format";
import { ESCROW_STATUS, formatJobBudget, formatJobDate } from "@/lib/jobEscrow";
import { formatWalletError } from "@/lib/walletErrors";
import { InboxSetup, PrivateWork, usePrivateDelivery } from "./PrivateWork";
import { receiptPattern } from "../../../public/zenthra-delivery.mjs";
import { JobLoading, JobNotice, JobReadError } from "./JobFeedback";

const LEGACY_KEY = ["legacy-jobs", arcMainnet.id, legacyJobsAddress] as const;
const LEGACY_CONTRACT = { address: legacyJobsAddress, abi: legacyJobsAbi } as const;
const PAGE_SIZE = BigInt(12);
const STATUS_LABELS = ["Open", "In Progress", "Submitted", "Completed", "Rejected", "Cancelled"];

const SETTLEMENT = {
  cancelJob: { label: "Cancel and refund", prompt: "Cancel this job and return the escrow to the poster?" },
  approve: { label: "Approve and pay", prompt: "Approve this work and release payment from the legacy escrow?" },
  reject: { label: "Reject and refund", prompt: "Reject this work and return the escrow to the poster?" },
} as const;

type Settlement = keyof typeof SETTLEMENT;
type Confirmation = { action: Settlement } | { action: "acceptBid"; index: number };
type TransactionStatus = { text: string; hash?: Hex; error?: boolean };

async function readLegacyJobs(offset: bigint, wallet: Address, signal: AbortSignal) {
  const client = getArcPublicClient();
  const [chainId, code, token, count, timeout, block] = await Promise.all([
    client.getChainId(),
    client.getCode({ address: legacyJobsAddress }),
    client.readContract({ ...LEGACY_CONTRACT, functionName: "usdc" }),
    client.readContract({ ...LEGACY_CONTRACT, functionName: "jobCount" }),
    client.readContract({ ...LEGACY_CONTRACT, functionName: "INPROGRESS_TIMEOUT" }),
    client.getBlock(),
  ]);
  if (chainId !== arcMainnet.id || !code || code === "0x" || !isAddressEqual(token, usdcAddress)) {
    throw new Error("Legacy escrow could not be verified.");
  }

  const remaining = count > offset ? count - offset : BigInt(0);
  const length = Number(remaining > PAGE_SIZE ? PAGE_SIZE : remaining);
  const page = Array.from({ length }, (_, index) => count - offset - BigInt(index + 1));
  const { ids, blockNumber } = length ? await checkJobPage("legacy", page, wallet, signal)
    : { ids: [], blockNumber: block.number };
  signal.throwIfAborted();
  const entries = await Promise.all(ids.map(async (id) => {
    const job = await client.readContract({ ...LEGACY_CONTRACT, blockNumber, functionName: "getJob", args: [id] });
    const poster = isAddressEqual(wallet, job.poster);
    if (!poster && !isAddressEqual(wallet, job.acceptedBidder)) return null;
    const bids = poster && job.status === ESCROW_STATUS.Open
      ? await client.readContract({ ...LEGACY_CONTRACT, blockNumber, functionName: "getBids", args: [id] })
      : [];
    return { job, bids };
  }));
  return { entries: entries.filter((entry) => entry !== null), count, timeout, timestamp: block.timestamp };
}

function LegacyJobCard({ job, bids, wallet, timestamp, timeout, pending, status, run }: {
  job: LegacyJob;
  bids: readonly LegacyBid[];
  wallet?: Address;
  timestamp: bigint;
  timeout: bigint;
  pending: boolean;
  status?: TransactionStatus;
  run: (jobId: bigint, data: Hex) => Promise<boolean>;
}) {
  const [confirmation, setConfirmation] = useState<Confirmation | null>(null);
  const [deliverableError, setDeliverableError] = useState("");
  const [reviewed, setReviewed] = useState("");
  const delivery = usePrivateDelivery();
  const identity = { escrow: legacyJobsAddress, id: job.id, agentId: BigInt(0), poster: job.poster, agent: job.acceptedBidder };
  const poster = Boolean(wallet && isAddressEqual(wallet, job.poster));
  const winner = Boolean(wallet && isAddressEqual(wallet, job.acceptedBidder));
  const open = job.status === ESCROW_STATUS.Open;
  const inProgress = job.status === ESCROW_STATUS.InProgress;
  const submitted = job.status === ESCROW_STATUS.Submitted;
  const deliveryDue = job.acceptedAt + timeout;
  const deliveryExpired = inProgress && timestamp >= deliveryDue;
  const actions: Settlement[] = [];
  if (poster && (open || deliveryExpired)) actions.push("cancelJob");
  if (poster && submitted) {
    if (!receiptPattern.test(job.deliverable) || reviewed === job.deliverable) actions.push("approve");
    actions.push("reject");
  }
  const activeConfirmation = confirmation && (confirmation.action === "acceptBid"
    ? poster && open && confirmation.index < bids.length
    : actions.includes(confirmation.action)) ? confirmation : null;

  async function confirm() {
    if (!activeConfirmation) return;
    if (activeConfirmation.action === "acceptBid" && !await delivery.ensureInbox()) return;
    const data = activeConfirmation.action === "acceptBid"
      ? encodeFunctionData({ abi: legacyJobsAbi, functionName: "acceptBid", args: [job.id, BigInt(activeConfirmation.index)] })
      : encodeFunctionData({ abi: legacyJobsAbi, functionName: activeConfirmation.action, args: [job.id] });
    if (await run(job.id, data)) setConfirmation(null);
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const deliverable = String(new FormData(event.currentTarget).get("deliverable") ?? "").trim();
    if (!deliverable) {
      setDeliverableError("Enter the completed work or a link to it.");
      return;
    }
    setDeliverableError("");
    const receipt = await delivery.upload(identity, deliverable);
    if (receipt) await run(job.id, encodeFunctionData({ abi: legacyJobsAbi, functionName: "submitWork", args: [job.id, receipt] }));
  }

  const confirmPrompt = activeConfirmation && (activeConfirmation.action === "acceptBid"
    ? "Select this bid and assign the job to the bidder?"
    : SETTLEMENT[activeConfirmation.action].prompt);

  return (
    <article className="card-surface space-y-4 rounded-2xl p-5 sm:p-6">
      <div className="flex flex-wrap items-center gap-3">
        <h2 className="font-display text-2xl text-headline">Job #{job.id.toString()}</h2>
        <span className="rounded-full border border-border bg-surface-muted px-2.5 py-0.5 text-xs font-medium text-headline-deep">
          {STATUS_LABELS[job.status] ?? "Unknown status"}
        </span>
        <p className="ml-auto font-medium text-foreground">{formatJobBudget(job.budget)} USDC</p>
      </div>
      <p className="whitespace-pre-wrap break-words text-sm leading-relaxed text-foreground">{job.description}</p>
      <p className="text-sm text-muted">
        Poster <span className="font-mono">{shortenAddress(job.poster)}</span>{poster ? " (you)" : ""}
        {job.acceptedBidder !== zeroAddress ? <> · Selected bidder <span className="font-mono">{shortenAddress(job.acceptedBidder)}</span>{winner ? " (you)" : ""}</> : null}
      </p>
      {inProgress ? <p className="text-sm text-muted">Delivery window ends {formatJobDate(deliveryDue)}.</p> : null}
      {poster && inProgress && <InboxSetup />}
      {delivery.status}
      {job.deliverable ? (
        <div className="border-t border-border pt-3">
          <h3 className="text-sm font-semibold text-foreground">Deliverable</h3>
          <PrivateWork key={job.deliverable} job={identity} receipt={job.deliverable} poster={poster} onRead={setReviewed} />
        </div>
      ) : null}
      {open && bids.length > 0 ? (
        <div className="border-t border-border pt-3">
          <h3 className="text-sm font-semibold text-foreground">Existing bids</h3>
          <ul className="mt-2 divide-y divide-border">
            {bids.map((bid, index) => (
              <li key={`${bid.bidder}-${index}`} className="flex flex-wrap items-center justify-between gap-2 py-2.5 text-sm">
                <div className="min-w-0">
                  <p><span className="font-mono text-muted">{shortenAddress(bid.bidder)}</span> · {formatJobBudget(bid.amount)} USDC</p>
                  {bid.message ? <p className="whitespace-pre-wrap break-words text-muted">{bid.message}</p> : null}
                </div>
                {poster ? <Button type="button" size="sm" variant="secondary" disabled={pending || delivery.busy}
                  onClick={() => setConfirmation({ action: "acceptBid", index })}>Select bid</Button> : null}
              </li>
            ))}
          </ul>
        </div>
      ) : open ? <p className="text-sm text-muted">No bids.</p> : null}
      {winner && inProgress ? (
        <form className="space-y-3 border-t border-border pt-3" onSubmit={submit}>
          <Textarea label="Deliverable" name="deliverable" rows={3} required disabled={pending || delivery.busy}
            hint="Zenthra encrypts up to 1,200 bytes locally. Only the receipt goes on Arc." error={deliverableError || undefined}
            onChange={() => setDeliverableError("")} />
          <Button type="submit" size="sm" disabled={pending || delivery.busy}>Submit work</Button>
        </form>
      ) : null}
      {activeConfirmation ? (
        <div className="space-y-3 rounded-xl border border-border bg-surface-muted p-3">
          <p className="text-sm text-foreground">{confirmPrompt}</p>
          <div className="flex flex-wrap gap-2">
            <Button type="button" size="sm" disabled={pending || delivery.busy} onClick={() => void confirm()}>
              {pending ? "Confirming…" : "Confirm"}
            </Button>
            <Button type="button" size="sm" variant="ghost" disabled={pending || delivery.busy} onClick={() => setConfirmation(null)}>Back</Button>
          </div>
        </div>
      ) : actions.length > 0 ? (
        <div className="flex flex-wrap gap-2">
          {actions.map((action) => (
            <Button key={action} type="button" size="sm" variant={action === "approve" ? "primary" : "secondary"}
              disabled={pending || delivery.busy} onClick={() => setConfirmation({ action })}>{SETTLEMENT[action].label}</Button>
          ))}
        </div>
      ) : null}
      {status ? (
        <p className={status.error ? "text-sm text-danger" : "text-sm text-muted"} role={status.error ? "alert" : "status"}>
          {status.text}
          {status.hash ? <a href={explorerTxUrl(status.hash)} className="ml-2 underline underline-offset-2"
            target="_blank" rel="noreferrer">View transaction</a> : null}
        </p>
      ) : null}
    </article>
  );
}

export function LegacyJobs() {
  const { address: wallet } = useAccount();
  const config = useConfig();
  const queryClient = useQueryClient();
  const { switchChainAsync } = useSwitchChain();
  const { sendTransactionAsync } = useSendTransaction();
  const locked = useRef(false);
  const [offset, setOffset] = useState(BigInt(0));
  const [transaction, setTransaction] = useState<{ jobId: bigint; status: TransactionStatus } | undefined>();
  const [pending, setPending] = useState(false);
  const query = useQuery({
    queryKey: [...LEGACY_KEY, offset.toString(), wallet],
    enabled: Boolean(wallet),
    gcTime: 0,
    queryFn: ({ signal }) => readLegacyJobs(offset, wallet!, signal),
    refetchInterval: 20_000,
    staleTime: 10_000,
  });

  async function run(jobId: bigint, data: Hex) {
    if (!wallet || locked.current) return false;
    locked.current = true;
    setPending(true);
    let hash: Hex | undefined;
    const report = (text: string, error = false) => setTransaction({ jobId, status: { text, hash, error } });

    try {
      if (getAccount(config).chainId !== arcMainnet.id) await switchChainAsync({ chainId: arcMainnet.id });
      const client = getArcPublicClient();
      await client.call({ account: wallet, to: legacyJobsAddress, data });
      const active = getAccount(config);
      if (!active.address || !isAddressEqual(wallet, active.address) || active.chainId !== arcMainnet.id) {
        report("Your wallet or network changed. Reopen the action and try again.", true);
        return false;
      }
      report("Confirm the transaction in your wallet.");
      hash = await sendTransactionAsync({ account: wallet, chainId: arcMainnet.id, connector: active.connector, to: legacyJobsAddress, data });
      report("Waiting for confirmation on Arc.");
      const receipt = await client.waitForTransactionReceipt({ hash, timeout: 60_000 });
      hash = receipt.transactionHash;
      if (receipt.status !== "success") {
        report("The transaction reverted. Refresh this job before trying again.", true);
        return false;
      }
      report("Transaction confirmed on Arc.");
      return true;
    } catch (error) {
      report(hash ? "Check the transaction status before trying again." : formatWalletError(error, "Could not complete this action. Refresh the job and try again."), true);
      return false;
    } finally {
      void queryClient.invalidateQueries({ queryKey: LEGACY_KEY });
      setPending(false);
      locked.current = false;
    }
  }

  if (!wallet) return (
    <JobNotice title="Connect to view your jobs">
      <p>Use the wallet that posted the job or won the bid.</p>
      <ConnectWallet size="md" />
    </JobNotice>
  );
  if (query.isPending) return <JobLoading label="Loading previous jobs…" />;
  if (query.isError && !query.data) return <JobReadError title="Could not load previous jobs" onRetry={() => void query.refetch()} />;
  if (!query.data?.count) return <JobNotice title="No previous jobs" />;

  const { entries, count, timeout, timestamp } = query.data;
  return (
    <div className="mx-auto max-w-3xl space-y-5">
      {!entries.length && <JobNotice title="No jobs for this wallet on this page" />}
      {entries.map(({ job, bids }) => (
        <LegacyJobCard key={`${wallet ?? "guest"}-${job.id}`} job={job} bids={bids} wallet={wallet}
          timestamp={timestamp} timeout={timeout} pending={pending} run={run}
          status={transaction?.jobId === job.id ? transaction.status : undefined} />
      ))}
      {offset > BigInt(0) || offset + PAGE_SIZE < count ? (
        <div className="flex justify-between gap-3">
          <Button type="button" variant="secondary" size="sm" disabled={pending || offset === BigInt(0)}
            onClick={() => setOffset(offset - PAGE_SIZE)}>Newer jobs</Button>
          <Button type="button" variant="secondary" size="sm" disabled={pending || offset + PAGE_SIZE >= count}
            onClick={() => setOffset(offset + PAGE_SIZE)}>Older jobs</Button>
        </div>
      ) : null}
    </div>
  );
}
