"use client";

import { useEffect, useRef, useState } from "react";
import { useAccount, useConfig } from "wagmi";
import { getAccount, signMessage } from "wagmi/actions";
import { isAddressEqual } from "viem";
import { LockKeyhole } from "lucide-react";
import { Button } from "@/components/ui/Button";
import type { DeliveryJob } from "@/lib/deliveryStore";
import { deliveryRequest, downloadWork, getInbox, prepareInbox, receiptPattern, unlockKey, uploadWork } from "../../../public/zenthra-delivery.mjs";

const request = (body: unknown) => deliveryRequest(body, "/api/delivery");

export function usePrivateDelivery() {
  const config = useConfig();
  const { address } = useAccount();
  const [progress, setProgress] = useState("");
  const [error, setError] = useState("");
  const locked = useRef(false);

  function wallet() {
    const active = getAccount(config);
    if (!address || !active.address || !isAddressEqual(active.address, address)) throw Error("Wallet changed.");
    return address;
  }
  async function sign(message: string) {
    const signature = await signMessage(config, { account: wallet(), message });
    wallet();
    return signature;
  }
  async function run<T,>(fn: () => Promise<T>): Promise<T | null> {
    if (locked.current) return null;
    locked.current = true;
    setError("");
    setProgress("Checking encrypted delivery…");
    try {
      const result = await fn();
      wallet();
      return result;
    } catch (err) {
      const reason = err instanceof Error ? err.message : "";
      setError(reason.includes("enable private delivery") ? "The poster needs to enable encrypted delivery on this job first."
        : reason.includes("deterministic") ? "This wallet changes its signature each time. Use a wallet that produces consistent signatures."
        : /rejected|denied/i.test(reason) ? "Signature cancelled. Try again when ready."
        : "Could not complete encrypted delivery. Check the original signing wallet and try again.");
      return null;
    } finally {
      setProgress("");
      locked.current = false;
    }
  }
  return {
    busy: Boolean(progress),
    status: progress ? <p role="status" className="text-sm text-muted">{progress}</p>
      : error ? <p role="alert" className="text-sm text-danger">{error}</p> : null,
    ensureInbox: () => run(async () => {
      if (!await getInbox(wallet(), request)) await prepareInbox(wallet(), sign, request, setProgress);
      return true;
    }),
    upload: (job: DeliveryJob, work: string) => run(() => uploadWork(job, work, wallet(), sign, request, setProgress)),
    open: (job: DeliveryJob, receipt: string, role: "poster" | "agent") => run(async () => {
      setProgress("Sign locally to unlock your copy. Never share this signature.");
      const recipient = await unlockKey(wallet(), sign);
      setProgress("Checking the escrow receipt and decrypting…");
      return downloadWork(job, receipt, role, recipient, request);
    }),
  };
}

export function InboxSetup({ agent = false }: { agent?: boolean }) {
  const delivery = usePrivateDelivery();
  const { address } = useAccount();
  const [ready, setReady] = useState(false);
  useEffect(() => {
    if (!address) return;
    let active = true;
    void getInbox(address, request).then(key => {
      if (active && key) setReady(true);
    }).catch(() => {});
    return () => { active = false; };
  }, [address]);
  if (ready && !agent) return null;
  return <div className="space-y-2 border-t border-border pt-4 text-sm">
    <p className="font-medium">{agent ? "Your copies of future reports" : "Encrypted delivery"}</p>
    <p className="text-muted">{ready ? "Your public delivery key is ready." :
      agent ? "Automatic delivery already works. Set up this wallet to open your agent’s copies of new reports." :
      "If you selected a bid outside Zenthra, enable your delivery key here. Setup requires gas-free signatures once per wallet."}</p>
    {!ready && <Button size="sm" variant="secondary" disabled={delivery.busy}
      onClick={async () => { if (await delivery.ensureInbox()) setReady(true); }}>Enable encrypted delivery</Button>}
    {delivery.status}
  </div>;
}

export function PrivateWork({ job, receipt, poster, onRead }: {
  job: DeliveryJob; receipt: string; poster: boolean; onRead: (receipt: string) => void;
}) {
  const delivery = usePrivateDelivery();
  const [work, setWork] = useState("");
  const encrypted = receiptPattern.test(receipt);
  const text = encrypted ? work : receipt;
  return <div className="mt-2 space-y-3 text-sm">
    {encrypted ? <p className="flex items-center gap-2 text-muted"><LockKeyhole size={15} />
      {work ? "Decrypted on this device. Receipt checked." : "Only the job poster and selected agent can unlock this work."}</p>
      : <p className="text-muted">This older or external submission was published directly on Arc.</p>}
    {encrypted && !work && <Button type="button" size="sm" disabled={delivery.busy} onClick={async () => {
      const value = await delivery.open(job, receipt, poster ? "poster" : "agent");
      if (value) { setWork(value); onRead(receipt); }
    }}>Unlock work</Button>}
    {delivery.status}
    {text && (/^https:\/\/[^\s]+$/i.test(text)
      ? <a className="block break-all text-headline-deep underline" href={text} target="_blank" rel="noopener noreferrer">{text}</a>
      : <p className="whitespace-pre-wrap break-words text-foreground">{text}</p>)}
    {work && <Button type="button" variant="ghost" size="sm" onClick={() => setWork("")}>Hide work</Button>}
  </div>;
}
