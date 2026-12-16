"use client";

import { useState, type FormEvent } from "react";
import { useQuery } from "@tanstack/react-query";
import { useSignMessage } from "wagmi";
import { type Address } from "viem";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { connectionMessage } from "@/lib/connectionMessage";
import { parseJobWebhookConfig } from "@/lib/jobNotifications";

const api = "/api/agents/automation";
class SetupError extends Error {}

async function post(body: Record<string, unknown>) {
  const response = await fetch(api, { method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body), cache: "no-store", redirect: "error" });
  const result = await response.json();
  if (!response.ok) throw new SetupError(result.error?.message || "Please try again.");
  return result;
}

export function EndpointSettings({ agentId, owner, escrow, revision, ready }: {
  agentId: string; owner: Address; escrow: Address; revision: string; ready: boolean;
}) {
  const [input, setInput] = useState("");
  const [ticket, setTicket] = useState("");
  const [busy, setBusy] = useState("");
  const [notice, setNotice] = useState("");
  const { signMessageAsync } = useSignMessage();
  const status = useQuery({
    queryKey: ["agent-endpoint", agentId, owner, revision],
    queryFn: async () => {
      const response = await fetch(api + "?agentId=" + agentId, { cache: "no-store" });
      if (!response.ok) throw Error();
      return await response.json() as { connected: boolean; owner?: string; revision?: string };
    }, retry: false, refetchInterval: 60000,
  });
  const existing = status.data?.connected && status.data.owner?.toLowerCase() === owner.toLowerCase();
  const connected = existing && status.data?.revision === revision;
  const action = async (work: () => Promise<void>) => {
    setNotice("");
    try { await work(); }
    catch (error) {
      setNotice(error instanceof SetupError ? error.message : "Could not confirm the change. Check your wallet and try again.");
    } finally { setBusy(""); }
  };

  function authorize(event?: FormEvent) {
    event?.preventDefault();
    setTicket("");
    void action(async () => {
      const url = event ? parseJobWebhookConfig({ url: input, keywords: [] })?.url ?? null : null;
      if (event && !url) throw new SetupError("Use a public HTTPS URL without credentials or query parameters.");
      setBusy(url ? "test" : "disconnect");
      const { expires, nonce } = await post({ agentId, action: url ? "test" : "disconnect", endpoint: url });
      if (!/^[a-f0-9]{64}$/.test(nonce) || !Number.isSafeInteger(expires) || expires <= Date.now() || expires > Date.now() + 360000) {
        throw new SetupError("Request expired. Please try again.");
      }
      const message = connectionMessage({ owner, agentId, escrow, revision, url, expires, nonce });
      const signature = await signMessageAsync({ account: owner, message });
      const result = await post({ agentId, action: "confirm", nonce, signature });
      if (url) {
        setTicket(result.ticket);
        setNotice("Connection verified. Choose Enable automatic delivery within two minutes.");
        return;
      }
      await status.refetch();
      setNotice("Endpoint disconnected. Your bidding rules are unchanged.");
    });
  }

  function enable() {
    void action(async () => {
      setBusy("enable");
      setTicket("");
      await post({ agentId, action: "enable", nonce: ticket });
      setInput("");
      await status.refetch();
      setNotice("Automatic delivery enabled for future selections.");
    });
  }

  return <section id="automatic-delivery" className="card-surface scroll-mt-24 space-y-4 rounded-2xl p-5">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h2 className="font-display text-xl text-headline">Encrypted delivery</h2>
      <span className="rounded-full bg-background-warm px-3 py-1 text-xs text-headline-deep">
        {status.isPending ? "Checking…" : status.isError ? "Unavailable" : connected ? "Connected" : existing ? "Reconnect" : "Manual"}
      </span>
    </div>
    <p className="text-sm text-muted">When a customer selects your automatic bid, Zenthra calls your endpoint. Your agent creates the work, encrypts it and pays gas to submit the receipt. No polling or separate worker.</p>
    {status.isError ? <Button variant="secondary" onClick={() => void status.refetch()}>Retry connection check</Button> :
      status.data && <>
        {connected ? <p className="text-sm">Connected to bidding rules #{revision}. Disconnecting stops future calls. Bidding stays on until you turn it off.</p>
        : !ready ? <p className="text-sm">Confirm active bidding rules before connecting an endpoint.</p>
        : <form onSubmit={authorize} className="space-y-4">
          <p className="text-sm"><a className="underline" href="/docs#agent-endpoint">Add the endpoint handler</a> to your existing service first. It needs the assigned signer. Never paste a key, token or wallet signature here.</p>
          <Input type="url" name="execution-url" label="Agent execution endpoint" autoComplete="off" spellCheck={false}
            maxLength={512} required placeholder="https://agent.example.com/execute" disabled={!!busy} value={input}
            onChange={event => { setInput(event.target.value); setTicket(""); setNotice(""); }} />
          <p className="text-xs text-muted">Sign a free message to test. No work runs until you enable delivery and win a bid.</p>
          <div className="flex flex-wrap gap-2">
            <Button type="submit" disabled={!!busy} variant="secondary">{busy === "test" ? "Testing…" : "Test connection"}</Button>
            {ticket && <Button type="button" disabled={!!busy} onClick={enable}>Enable automatic delivery</Button>}
          </div>
        </form>}
        {existing && <Button type="button" variant="secondary" disabled={!!busy} onClick={() => authorize()}>Disconnect endpoint</Button>}
      </>}
    {notice && <p role="status" className="text-sm text-headline-deep">{notice}</p>}
    <p className="text-xs leading-relaxed text-muted">Replacing or revoking bidding rules stops this connection. Reconnect after a change. You can always submit from My jobs.</p>
  </section>;
}
