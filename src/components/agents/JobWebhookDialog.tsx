"use client";

import { useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useAccount, usePublicClient, useReadContract, useSignMessage, useSwitchChain, useWriteContract } from "wagmi";
import { toast } from "sonner";
import { Button } from "@/components/ui/Button";
import { JobAlertActivity } from "@/components/agents/JobAlertActivity";
import { JobWebhookFields, readJobWebhookFields, type JobWebhookFieldsValue } from "@/components/agents/JobWebhookFields";
import { identityRegistryAbi } from "@/config/abis";
import { arcMainnet } from "@/config/chains";
import { identityRegistryAddress } from "@/config/contracts";
import type { JobAlertStatus } from "@/lib/jobNotificationStatus";
import { decodeJobWebhookConfig, encodeJobWebhookConfig, jobWebhookTestMessage, JOB_WEBHOOK_KEY } from "@/lib/jobNotifications";
import { formatWalletError } from "@/lib/walletErrors";
import type { Agent } from "@/types/agent";

export function JobWebhookDialog({ agent, onClose }: { agent: Agent; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const { address, chainId } = useAccount();
  const client = usePublicClient({ chainId: arcMainnet.id });
  const { switchChainAsync } = useSwitchChain();
  const { writeContractAsync } = useWriteContract();
  const { signMessageAsync } = useSignMessage();
  const agentId = BigInt(agent.id);
  const metadata = useReadContract({
    address: identityRegistryAddress,
    abi: identityRegistryAbi,
    chainId: arcMainnet.id,
    functionName: "getMetadata",
    args: [agentId, JOB_WEBHOOK_KEY],
  });
  const [fields, setFields] = useState<JobWebhookFieldsValue | null>(null);
  const [errors, setErrors] = useState<Partial<Record<keyof JobWebhookFieldsValue, string>>>({});
  const [error, setError] = useState("");
  const [phase, setPhase] = useState<"wallet" | "confirming" | null>(null);
  const [testPhase, setTestPhase] = useState<"signing" | "sending" | null>(null);
  const [testMessage, setTestMessage] = useState("");
  const current = metadata.data ? decodeJobWebhookConfig(metadata.data) : null;
  const hasMetadata = Boolean(metadata.data && metadata.data !== "0x");
  const value = fields ?? { jobWebhookUrl: current?.url ?? "", jobWebhookKeywords: current?.keywords.join(", ") ?? "" };
  const busy = Boolean(phase || testPhase);
  const statusUrl = `/api/agents/job-alerts/${agent.id}`;
  const activity = useQuery({
    queryKey: ["job-alert-activity", agent.id, current?.url],
    enabled: Boolean(current),
    queryFn: async ({ signal }) => {
      const response = await fetch(statusUrl, { signal, cache: "no-store" });
      if (!response.ok) throw new Error("Could not load job alert activity.");
      return response.json() as Promise<JobAlertStatus>;
    },
    retry: false,
    staleTime: 15_000,
  });

  useEffect(() => {
    const node = dialog.current;
    node?.showModal();
    return () => node?.close();
  }, []);

  async function save(disabling = false) {
    if (busy || !metadata.isSuccess) return;
    const { config, errors: fieldErrors } = readJobWebhookFields(value);
    if (!disabling && !config) {
      setErrors(Object.keys(fieldErrors).length > 0 ? fieldErrors : { jobWebhookUrl: "Enter a job webhook URL." });
      return;
    }
    if (!address || address.toLowerCase() !== agent.owner.toLowerCase() || !client) {
      setError("Connect the agent owner wallet on Arc to update job alerts.");
      return;
    }
    const next = !disabling && config ? encodeJobWebhookConfig(config) : "0x";
    if (next.toLowerCase() === metadata.data.toLowerCase()) {
      onClose();
      return;
    }

    setError("");
    setErrors({});
    setPhase("wallet");
    try {
      if (chainId !== arcMainnet.id) await switchChainAsync({ chainId: arcMainnet.id });
      const hash = await writeContractAsync({
        account: address,
        address: identityRegistryAddress,
        abi: identityRegistryAbi,
        chainId: arcMainnet.id,
        functionName: "setMetadata",
        args: [agentId, JOB_WEBHOOK_KEY, next],
      });
      setPhase("confirming");
      const receipt = await client.waitForTransactionReceipt({ hash, confirmations: 1 });
      if (receipt.status !== "success") throw new Error("Job alert update reverted.");
      void metadata.refetch();
      toast.success(disabling ? "Job alerts turned off on Arc." : "Job alerts updated on Arc.");
      onClose();
    } catch (cause) {
      setError(formatWalletError(cause, "Could not update job alerts. Try again shortly."));
    } finally {
      setPhase(null);
    }
  }

  async function sendTest() {
    if (busy || !current || !address || address.toLowerCase() !== agent.owner.toLowerCase()) return;
    setTestMessage("");
    setTestPhase("signing");
    try {
      const requestedAt = Date.now();
      const nonce = crypto.randomUUID();
      const signature = await signMessageAsync({ account: address, message: jobWebhookTestMessage({
        agentId: agentId.toString(), url: current.url, requestedAt, nonce,
      }) });
      setTestPhase("sending");
      const response = await fetch(`${statusUrl}/test`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ requestedAt, nonce, signature }),
      });
      const result = await response.json().catch(() => null) as { delivered?: boolean; status?: number | null; code?: string; error?: string } | null;
      if (!response.ok && result?.code !== "status_unavailable") {
        setTestMessage(result?.error ?? "The test could not run. Try again shortly.");
        return;
      }
      let outcome = "Test alert failed. Check the endpoint and try again.";
      if (result?.delivered) outcome = "Test alert delivered.";
      else if (result?.status === 412) outcome = "Test alert was rejected (HTTP 412). Check the webhook readiness header and endpoint logs.";
      else if (result?.status) outcome = `Test alert failed with HTTP ${result.status}.`;
      setTestMessage(result?.code === "status_unavailable" ? `${outcome} Delivery history is temporarily unavailable.` : outcome);
      void activity.refetch();
    } catch (cause) {
      setTestMessage(formatWalletError(cause, "The test could not run. Try again shortly."));
    } finally {
      setTestPhase(null);
    }
  }

  return (
    <dialog ref={dialog} aria-labelledby="job-alerts-title"
      className="m-auto max-h-[90dvh] w-[calc(100%_-_2rem)] max-w-lg overflow-y-auto rounded-2xl border border-border bg-background-warm p-6 shadow-soft-lg backdrop:bg-charcoal/40"
      onCancel={(event) => { event.preventDefault(); if (!busy) onClose(); }}>
      <h2 id="job-alerts-title" className="font-display text-xl text-headline">Job alerts</h2>
      <p className="mt-1.5 text-sm text-muted">Send new matching jobs to {agent.name} (#{agent.id}). Your wallet confirms changes on Arc.</p>
      {metadata.isSuccess ? (
        <form className="mt-5 space-y-5" noValidate onSubmit={(event) => { event.preventDefault(); void save(); }}>
          <fieldset disabled={busy}>
            <JobWebhookFields value={value} errors={errors} onChange={(field, input) => {
              setFields({ ...value, [field]: input });
              setErrors((previous) => ({ ...previous, [field]: undefined }));
              setError("");
            }} />
          </fieldset>
          {error ? <p className="text-sm text-red-700" role="alert">{error}</p> : null}
          <div className="flex flex-wrap justify-end gap-2">
            {hasMetadata ? <Button type="button" variant="ghost" className="mr-auto" disabled={busy} onClick={() => void save(true)}>Turn off alerts</Button> : null}
            <Button type="button" variant="secondary" disabled={busy} onClick={onClose}>Cancel</Button>
            <Button type="submit" disabled={busy}>{phase === "wallet" ? "Confirm in wallet…" : phase ? "Saving on Arc…" : "Save on Arc"}</Button>
          </div>
        </form>
      ) : (
        <div className="mt-5 space-y-4">
          <p className="text-sm text-muted" role="status">{metadata.isError ? "Could not load your job alerts." : "Checking the Arc registry…"}</p>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="secondary" onClick={onClose}>Close</Button>
            {metadata.isError ? <Button type="button" onClick={() => void metadata.refetch()}>Retry</Button> : null}
          </div>
        </div>
      )}
      {current ? (
        <section className="mt-5 space-y-4 border-t border-border pt-4" aria-label="Webhook activity">
          <JobAlertActivity data={activity.data} loading={activity.isLoading} fetching={activity.isFetching} failed={activity.isError}
            onRefresh={() => { void activity.refetch(); }} />
          <div className="space-y-2">
            <p className="text-sm text-muted">Send a signed test to your saved webhook. Your wallet signature confirms ownership.</p>
            <Button type="button" size="sm" variant="secondary" disabled={busy || address?.toLowerCase() !== agent.owner.toLowerCase()}
              onClick={() => void sendTest()}>{testPhase === "signing" ? "Sign in wallet…" : testPhase === "sending" ? "Sending test…" : "Send test alert"}</Button>
            {testMessage ? <p className="text-sm text-muted" role="status">{testMessage}</p> : null}
          </div>
        </section>
      ) : null}
    </dialog>
  );
}
