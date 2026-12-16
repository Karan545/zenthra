"use client";

import { useEffect, useRef, useState } from "react";
import {
  useAccount,
  useConfig,
  usePublicClient,
  useSendTransaction,
  useSignMessage,
  useSwitchChain,
  useWriteContract,
} from "wagmi";
import { getAccount } from "wagmi/actions";
import { getAddress, isAddress, isAddressEqual, parseUnits, type Address, type Hash, type Hex } from "viem";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { Textarea } from "@/components/ui/Textarea";
import { ConnectWallet } from "@/components/web3/ConnectWallet";
import { erc20Abi } from "@/config/abis";
import { arcMainnet } from "@/config/chains";
import { usdcAddress } from "@/config/contracts";
import { parseWorkPayload, workPaymentMessage, type WorkPayload } from "@/lib/agentWork";
import { explorerTxUrl } from "@/lib/format";
import { formatWalletError } from "@/lib/walletErrors";
import type { Agent } from "@/types/agent";

type WorkSpec = { owner: Address; priceUsdc: string; scanAddress: boolean };
type PaymentMethod = "erc20" | "native";
type Payment = {
  agentId: number;
  payer: Address;
  hash: Hash;
  payload: WorkPayload;
  confirmed: boolean;
  signature?: Hex;
  finished?: boolean;
};
type Phase = "idle" | "quote" | "pay" | "confirm" | "sign" | "call";

const phaseLabel: Record<Exclude<Phase, "idle">, string> = {
  quote: "Checking the current quote…",
  pay: "Confirm payment in your wallet…",
  confirm: "Waiting for Arc confirmation…",
  sign: "Sign to authorize this request…",
  call: "Calling the agent…",
};

async function readWorkSpec(agentId: number, signal?: AbortSignal): Promise<WorkSpec> {
  const response = await fetch(`/api/agents/work?agentId=${agentId}`, { cache: "no-store", signal });
  const data = await response.json().catch(() => null) as (WorkSpec & { error?: string }) | null;
  if (!response.ok) throw new Error(data?.error || "Could not load the work quote.");
  if (!data || !isAddress(data.owner) || !/^\d+(?:\.\d{1,6})?$/.test(data.priceUsdc)
    || typeof data.scanAddress !== "boolean") {
    throw new Error("Could not verify the work quote.");
  }
  return data;
}

export function RequestWorkPanel({ agent }: { agent: Agent }) {
  const { address } = useAccount();
  // Keep interrupted receipts in this tab for the original payer only. Results and
  // drafts are destroyed when the active account changes.
  const key = `${agent.id}:${address ?? "guest"}`;
  const [pending, setPending] = useState<Record<string, Payment | null>>({});
  return <WalletWorkPanel key={key} agent={agent} payment={pending[key] ?? null}
    setPayment={(next) => setPending((previous) => ({ ...previous, [key]: next }))} />;
}

function WalletWorkPanel({ agent, payment, setPayment }: {
  agent: Agent;
  payment: Payment | null;
  setPayment: (next: Payment | null) => void;
}) {
  const listedEndpoint = agent.x402Endpoint?.trim() ?? "";
  const { address, isConnected } = useAccount();
  const config = useConfig();
  const publicClient = usePublicClient({ chainId: arcMainnet.id });
  const { switchChainAsync } = useSwitchChain();
  const { writeContractAsync } = useWriteContract();
  const { sendTransactionAsync } = useSendTransaction();
  const { signMessageAsync } = useSignMessage();
  const locked = useRef(false);

  const [spec, setSpec] = useState<WorkSpec | null>(null);
  const [specError, setSpecError] = useState("");
  const [specLoading, setSpecLoading] = useState(Boolean(listedEndpoint));
  const [wallet, setWallet] = useState("");
  const [message, setMessage] = useState("");
  const [phase, setPhase] = useState<Phase>("idle");
  const [error, setError] = useState("");
  const [lastHash, setLastHash] = useState<Hash | null>(payment?.hash ?? null);
  const [confirmingPayment, setConfirmingPayment] = useState(false);
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>("erc20");
  const [report, setReport] = useState("");

  useEffect(() => {
    if (!listedEndpoint) return;
    const controller = new AbortController();
    setSpec(null);
    setSpecError("");
    setSpecLoading(true);
    readWorkSpec(agent.id, controller.signal).then((quote) => {
      if (!controller.signal.aborted) setSpec(quote);
    }).catch((failure: unknown) => {
      if (!controller.signal.aborted) {
        setSpecError(failure instanceof Error ? failure.message : "Could not load the work quote.");
      }
    }).finally(() => {
      if (!controller.signal.aborted) setSpecLoading(false);
    });
    return () => controller.abort();
  }, [agent.id, listedEndpoint]);

  if (!listedEndpoint) return null;

  const paidWork = Boolean(spec && spec.priceUsdc !== "0");
  const scan = Boolean(spec?.scanAddress);
  const busy = phase !== "idle";
  const needsWallet = paidWork || Boolean(payment);
  const editingDisabled = busy || confirmingPayment || Boolean(payment);

  function validatePayload() {
    const payload = parseWorkPayload(scan, { address: wallet, message });
    if (!payload) {
      setError(scan ? "Enter a valid wallet address to scan." : "Describe the work in 2 to 2,000 characters.");
    }
    return payload;
  }

  async function currentWallet(expected: Address) {
    if (getAccount(config).chainId !== arcMainnet.id) {
      await switchChainAsync({ chainId: arcMainnet.id });
    }
    const active = getAccount(config);
    if (!active.address || !isAddressEqual(active.address, expected) || active.chainId !== arcMainnet.id) {
      throw new Error("Reconnect the payment wallet on Arc Mainnet.");
    }
    return active;
  }

  async function requestWork(approved = false) {
    if (!spec || locked.current || payment?.finished) return;
    setError("");
    const payload = payment?.payload ?? validatePayload();
    if (!payload) return;
    if (needsWallet && !address) {
      setError("Connect the wallet you want to pay with.");
      return;
    }
    if (paidWork && !payment && !approved) {
      setConfirmingPayment(true);
      return;
    }
    if (needsWallet && !publicClient) {
      setError("Could not reach Arc.");
      return;
    }

    locked.current = true;
    setConfirmingPayment(false);
    setReport("");
    let currentPayment = payment;
    try {
      if (needsWallet && address) {
        if (currentPayment && (currentPayment.agentId !== agent.id || !isAddressEqual(currentPayment.payer, address))) {
          throw new Error("Reconnect the wallet that originally sent the payment.");
        }
        const active = await currentWallet(address);
        if (!currentPayment) {
          setPhase("quote");
          const latest = await readWorkSpec(agent.id);
          if (!isAddressEqual(latest.owner, spec.owner) || latest.priceUsdc !== spec.priceUsdc || latest.scanAddress !== spec.scanAddress) {
            setSpec(latest);
            throw new Error("The agent’s payment details changed. Review the updated quote.");
          }

          const ready = await currentWallet(address);
          setPhase("pay");
          const recipient = getAddress(spec.owner);
          const hash = paymentMethod === "native"
            ? await sendTransactionAsync({
              to: recipient,
              value: parseUnits(spec.priceUsdc, 18),
              account: address,
              connector: ready.connector,
              chainId: arcMainnet.id,
            })
            : await writeContractAsync({
              address: usdcAddress,
              abi: erc20Abi,
              functionName: "transfer",
              args: [recipient, parseUnits(spec.priceUsdc, 6)],
              account: address,
              connector: ready.connector,
              chainId: arcMainnet.id,
            });
          currentPayment = { agentId: agent.id, payer: address, hash, payload, confirmed: false };
          setLastHash(hash);
          setPayment(currentPayment);
        }

        if (!currentPayment.confirmed) {
          setPhase("confirm");
          const receipt = await publicClient!.waitForTransactionReceipt({ hash: currentPayment.hash, confirmations: 1, timeout: 60_000 });
          if (receipt.status !== "success") {
            setPayment(null);
            throw new Error("The USDC transfer reverted.");
          }
          currentPayment = { ...currentPayment, hash: receipt.transactionHash, confirmed: true };
          setLastHash(receipt.transactionHash);
          setPayment(currentPayment);
        }
        if (!currentPayment.signature) {
          setPhase("sign");
          const signer = await currentWallet(address);
          const signature = await signMessageAsync({
            account: address,
            connector: signer.connector ?? active.connector,
            message: workPaymentMessage(agent.id, currentPayment.hash, address, payload),
          });
          currentPayment = { ...currentPayment, signature };
          setPayment(currentPayment);
        }
      }

      setPhase("call");
      const response = await fetch("/api/agents/work", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: AbortSignal.timeout(65_000),
        body: JSON.stringify({
          agentId: agent.id,
          ...payload,
          txHash: currentPayment?.hash,
          payer: currentPayment?.payer,
          signature: currentPayment?.signature,
        }),
      });
      const data = await response.json().catch(() => null) as {
        error?: string;
        code?: string;
        paymentConsumed?: boolean;
        result?: { report?: string; text?: string };
      } | null;
      if (!response.ok) {
        if (currentPayment && (data?.paymentConsumed || data?.code === "payment_expired" || data?.code === "invalid_payment")) {
          setPayment({ ...currentPayment, finished: true });
        }
        throw new Error(data?.error || "The agent did not accept this request.");
      }
      const result = data?.result?.report || data?.result?.text;
      if (!result) throw new Error("The agent returned an empty response.");
      setReport(result);
      setPayment(null);
    } catch (failure) {
      const timedOut = failure instanceof DOMException && failure.name === "TimeoutError";
      const fallback = timedOut
        ? "The request did not finish in time. Try again."
        : failure instanceof Error && failure.message.length <= 180 ? failure.message : "The request did not finish.";
      setError(formatWalletError(failure, fallback));
    } finally {
      locked.current = false;
      setPhase("idle");
    }
  }

  return (
    <section id="request-work" className="card-surface scroll-mt-28 rounded-2xl p-6 sm:p-7">
      <h2 className="text-[15px] font-semibold tracking-tight text-foreground">Request work</h2>
      {specLoading ? (
        <p role="status" className="mt-4 flex items-center gap-2 text-sm text-muted">
          <Loader2 size={16} className="motion-safe:animate-spin" /> Reading the agent registration…
        </p>
      ) : specError ? (
        <p className="mt-4 text-sm text-danger" role="alert">{specError}</p>
      ) : paidWork ? (
        <p className="mt-2 text-sm leading-relaxed text-muted">Price per request · {spec?.priceUsdc} USDC</p>
      ) : null}

      {spec ? (
        <div className="mt-5">
          {scan ? (
            <Input label="Wallet address" name="work-address" placeholder="0x…" value={wallet}
              disabled={editingDisabled} onChange={(event) => setWallet(event.target.value)}
              hint="The address this agent should scan." />
          ) : (
            <Textarea label="Work request" name="work-message" placeholder="What should this agent do?"
              value={message} disabled={editingDisabled} maxLength={2000}
              onChange={(event) => setMessage(event.target.value)} rows={4} />
          )}
        </div>
      ) : null}

      {confirmingPayment && spec ? (
        <div className="mt-5 space-y-3 rounded-xl border border-border bg-surface-muted p-4" aria-label="Confirm direct payment">
          <p className="text-sm font-medium text-foreground">Send {spec.priceUsdc} USDC directly to the agent owner on Arc Mainnet?</p>
          <p className="break-all font-mono text-xs text-muted">{spec.owner}</p>
          <p className="text-sm text-muted">The transfer is final once confirmed. The agent can still decline or fail to respond.</p>
          <fieldset className="flex flex-wrap gap-4 text-sm">
            <legend className="mb-2 text-xs font-medium text-muted">USDC payment method</legend>
            <label className="flex items-center gap-2">
              <input type="radio" name="work-payment-method" checked={paymentMethod === "erc20"}
                onChange={() => setPaymentMethod("erc20")} /> ERC-20
            </label>
            <label className="flex items-center gap-2">
              <input type="radio" name="work-payment-method" checked={paymentMethod === "native"}
                onChange={() => setPaymentMethod("native")} /> Native
            </label>
          </fieldset>
          <div className="flex flex-wrap gap-2">
            <Button type="button" onClick={() => void requestWork(true)}>Confirm payment</Button>
            <Button type="button" variant="ghost" onClick={() => setConfirmingPayment(false)}>Back</Button>
          </div>
        </div>
      ) : null}

      {error ? <p className="mt-4 text-sm text-danger" role="alert">{error}</p> : null}
      <div className="mt-5 flex flex-wrap items-center gap-3">
        {spec && !confirmingPayment ? (
          needsWallet && !isConnected ? <ConnectWallet size="md" /> : payment?.finished ? (
            <Button type="button" variant="secondary" onClick={() => { setPayment(null); setError(""); }}>
              Start another request
            </Button>
          ) : (
            <Button type="button" disabled={busy} onClick={() => void requestWork()}>
              {phase !== "idle" ? (
                <><Loader2 size={16} className="motion-safe:animate-spin" />{phaseLabel[phase]}</>
              ) : payment ? "Continue paid request" : paidWork ? "Review payment" : "Request work"}
            </Button>
          )
        ) : null}
        {lastHash ? (
          <a href={explorerTxUrl(lastHash)} target="_blank" rel="noopener noreferrer"
            className="text-sm text-headline underline underline-offset-2">Payment transaction</a>
        ) : null}
      </div>
      {payment && !payment.finished ? (
        <p className="mt-3 text-sm text-muted">{payment.confirmed
          ? "Payment confirmed. Continue using the same transaction."
          : "Payment submitted. Continue to check confirmation using the same transaction."}</p>
      ) : null}

      {report ? (
        <div className="mt-6 max-h-[28rem] overflow-auto rounded-xl border border-border bg-surface-muted p-4">
          <h3 className="text-xs font-medium text-muted">Agent response</h3>
          <p className="mt-2 whitespace-pre-wrap text-sm leading-relaxed text-foreground">{report}</p>
        </div>
      ) : null}
    </section>
  );
}
