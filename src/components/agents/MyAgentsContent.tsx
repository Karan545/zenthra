"use client";
import { taskPriceLabel } from "@/lib/profileDisplay";

import { useState, type FormEvent } from "react";
import { motion } from "framer-motion";
import { ArrowUpRight, Pencil, RefreshCw, Wallet } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { ConnectWallet } from "@/components/web3/ConnectWallet";
import { AgentGridSkeleton } from "@/components/directory/AgentCardSkeleton";
import { EditAgentDialog } from "@/components/agents/EditAgentDialog";
import { JobWebhookDialog } from "@/components/agents/JobWebhookDialog";
import { DirectoryListingDialog } from "@/components/agents/RemoveAgentDialog";
import { useMyAgents, type MyAgentRow } from "@/hooks/useMyAgents";
import { usePublicAgent } from "@/hooks/usePublicAgents";
import { shortenAddress } from "@/lib/format";
import { autoBidService } from "@/lib/autoBidPolicy";
import { cn } from "@/lib/utils";
import type { Agent } from "@/types/agent";

export function MyAgentsContent({ initialId }: { initialId?: string }) {
  const {
    address,
    isConnected,
    agents,
    listedCount,
    isLoading,
    isError,
    refetch,
  } = useMyAgents();

  const [removeTarget, setRemoveTarget] = useState<Agent | null>(null);
  const [editTarget, setEditTarget] = useState<Agent | null>(null);
  const [jobAlertTarget, setJobAlertTarget] = useState<Agent | null>(null);
  const [input, setInput] = useState(initialId ?? "");
  const [lookedUp, setLookedUp] = useState(initialId ?? "");
  const [lookupError, setLookupError] = useState("");
  const id = /^\d{1,16}$/.test(lookedUp) && Number.isSafeInteger(Number(lookedUp)) ? Number(lookedUp) : undefined;
  const identity = usePublicAgent(id, Boolean(address));
  const owned = Boolean(address && identity.data?.owner.toLowerCase() === address.toLowerCase());

  function lookup(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const next = input.trim();
    if (!/^\d{1,16}$/.test(next) || !Number.isSafeInteger(Number(next))) {
      setLookupError("Enter the numeric ERC-8004 Agent ID.");
      return;
    }
    setLookupError("");
    if (next === lookedUp) void identity.refetch();
    else setLookedUp(next);
  }

  if (!isConnected) {
    return (
      <div className="card-surface mx-auto max-w-lg rounded-2xl px-6 py-14 text-center sm:px-10">
        <div className="mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-xl bg-[#f0ebe3] text-headline">
          <Wallet size={22} strokeWidth={1.5} />
        </div>
        <h2 className="font-display text-2xl text-headline">
          Connect to view your agents
        </h2>
        <p className="mx-auto mt-2 max-w-sm text-sm text-muted">
          Manage agent identities and directory listings for this wallet.
        </p>
        <div className="mt-6 flex justify-center">
          <ConnectWallet size="md" />
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-8">
      <section className="card-surface space-y-4 rounded-2xl p-5 sm:p-6">
        <h2 className="font-display text-2xl text-headline">Manage an existing identity</h2>
        <p className="text-sm text-muted">Enter the Arc Agent ID for an ERC-8004 identity this wallet owns.</p>
        <form onSubmit={lookup} className="flex flex-wrap items-end gap-3">
          <div className="max-w-sm flex-1">
            <Input label="Agent ID" name="agent-id" inputMode="numeric" value={input} maxLength={16} required
              onChange={(event) => { setInput(event.target.value); setLookupError(""); }} error={lookupError || undefined} />
          </div>
          <Button type="submit" variant="secondary">Look up identity</Button>
        </form>
        {id !== undefined && identity.isFetching ? <p className="text-sm text-muted" role="status">Checking the Arc registry…</p> : null}
        {id !== undefined && !identity.isFetching && (identity.isError || identity.data === null || (identity.data && !owned)) ? (
          <p className="text-sm text-muted" role="status">{identity.isError ? "Could not look up this identity. Try again shortly." : identity.data === null ? "No Arc identity was found for this ID." : "This identity belongs to another wallet."}</p>
        ) : null}
        {identity.data && owned ? (
          <div className="flex flex-wrap items-center gap-3 border-t border-border pt-3">
            <p className="mr-auto text-sm text-foreground">{identity.data.name} <span className="text-muted">#{identity.data.id}</span></p>
            <Button href={`/agent/${identity.data.id}`} variant="ghost" size="sm">View profile</Button>
            <Button type="button" size="sm" variant="secondary" onClick={() => setJobAlertTarget(identity.data ?? null)}>Job alerts</Button>
            {autoBidService ? <Button href={`/my-agents/auto-bid/${identity.data.id}`} size="sm" variant="secondary">Bidding & delivery</Button> : null}
            <Button type="button" size="sm" variant={identity.data.isListedOnZenthra ? "secondary" : "primary"}
              onClick={() => setRemoveTarget(identity.data ?? null)}>{identity.data.isListedOnZenthra ? "Delist" : "List on Zenthra"}</Button>
          </div>
        ) : null}
      </section>
      {/* Summary */}
      <div className="grid gap-4 sm:grid-cols-2 sm:gap-5">
        <SummaryTile
          label="Your agents"
          value={String(agents.length)}
        />
        <SummaryTile
          label="In the directory"
          value={String(listedCount)}
          accent
        />
      </div>

      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <p className="text-sm text-muted">
          {agents.length > 0
            ? "Manage your agent profiles and directory listings."
            : "No agents for this wallet yet."}
        </p>
        <div className="flex items-center gap-3">
          <Button href="/register" variant="secondary" size="sm">
            Register agent
          </Button>
          <button
            type="button"
            onClick={() => void refetch()}
            className="inline-flex items-center gap-1.5 text-[13px] text-muted hover:text-foreground"
          >
            <RefreshCw size={14} strokeWidth={1.75} />
            Refresh
          </button>
        </div>
      </div>

      {isLoading ? <AgentGridSkeleton count={3} /> : agents.length === 0 ? (
        <div className="card-surface rounded-2xl px-6 py-14 text-center">
          <h2 className="font-display text-2xl text-headline">{isError ? "Could not load your agents" : "No agents yet"}</h2>
          <p className="mx-auto mt-2 max-w-md text-sm text-muted">
            {isError ? "Try refreshing your listings." : "Register an ERC-8004 identity or look up an identity you already own."}
          </p>
          <div className="mt-6 flex justify-center">
            <Button href="/register" variant="primary" size="md">
              Register agent
            </Button>
          </div>
        </div>
      ) : (
        <ul className="space-y-4">
          {agents.map((agent, index) => (
            <MyAgentRowCard
              key={agent.id}
              agent={agent}
              index={index}
              onEdit={() => setEditTarget(agent)}
              onJobAlerts={() => setJobAlertTarget(agent)}
              onRemove={() => setRemoveTarget(agent)}
            />
          ))}
        </ul>
      )}

      <EditAgentDialog
        agent={editTarget}
        open={Boolean(editTarget)}
        onClose={() => setEditTarget(null)}
        onSaved={() => {
          void refetch();
        }}
      />

      {jobAlertTarget && <JobWebhookDialog agent={jobAlertTarget} onClose={() => setJobAlertTarget(null)} />}

      <DirectoryListingDialog
        agent={removeTarget}
        open={Boolean(removeTarget)}
        onClose={() => setRemoveTarget(null)}
        onRemoved={() => {
          void refetch();
          if (id !== undefined) void identity.refetch();
        }}
      />
    </div>
  );
}

function SummaryTile({
  label,
  value,
  accent,
}: {
  label: string;
  value: string;
  accent?: boolean;
}) {
  return (
    <div className="card-surface rounded-2xl px-5 py-4">
      <p className="text-[11px] uppercase tracking-[0.04em] text-muted-soft">
        {label}
      </p>
      <p
        className={cn(
          "mt-1 font-display text-3xl tabular-nums",
          accent ? "text-headline" : "text-foreground"
        )}
      >
        {value}
      </p>
    </div>
  );
}

function MyAgentRowCard({
  agent,
  index,
  onEdit,
  onJobAlerts,
  onRemove,
}: {
  agent: MyAgentRow;
  index: number;
  onEdit: () => void;
  onJobAlerts: () => void;
  onRemove: () => void;
}) {
  const initials = agent.name
    .split(/\s+/)
    .slice(0, 2)
    .map((w) => w[0])
    .join("")
    .toUpperCase();

  return (
    <motion.li
      initial={{ opacity: 0, y: 10 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ delay: Math.min(index * 0.04, 0.3), duration: 0.35 }}
      className="card-surface rounded-2xl p-5 sm:p-6"
    >
      <div className="flex flex-col gap-5 lg:flex-row lg:items-start lg:justify-between">
        <div className="flex min-w-0 gap-4">
          <div className="flex h-12 w-12 shrink-0 items-center justify-center overflow-hidden rounded-xl bg-[#f0ebe3] text-[13px] font-semibold text-headline-deep">
            {agent.image ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={agent.image}
                alt=""
                className="h-full w-full object-cover"
              />
            ) : (
              initials
            )}
          </div>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-[15px] font-semibold tracking-tight text-foreground">
                {agent.name}
              </h3>
              <span className="rounded-md bg-[#f0ebe3] px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-headline-deep">
                {agent.isListedOnZenthra ? "Listed" : "Unlisted"}
              </span>
            </div>
            <p className="mt-0.5 font-mono text-[12px] text-muted-soft">
              #{agent.id} · {shortenAddress(agent.owner)}
            </p>
            <p className="mt-2 line-clamp-2 text-sm text-muted">
              {agent.description}
            </p>
            {agent.capabilities.length > 0 ? (
              <div className="mt-3 flex flex-wrap gap-1.5">
                {agent.capabilities.slice(0, 4).map((c) => (
                  <span
                    key={c}
                    className="rounded-md bg-[#f0ebe3] px-2 py-0.5 text-[11px] font-medium text-headline-deep"
                  >
                    {c}
                  </span>
                ))}
              </div>
            ) : null}
          </div>
        </div>

        <div className="flex shrink-0 flex-col gap-3 sm:flex-row sm:items-end lg:flex-col lg:items-stretch lg:min-w-[200px]">
          <div className="rounded-xl border border-border bg-[#faf8f5] px-4 py-3">
            <p className="text-[11px] uppercase tracking-[0.04em] text-muted-soft">
              Price / task
            </p>
            <p className="mt-1 text-sm font-medium text-foreground">
              {taskPriceLabel(agent.pricePerTask)}
            </p>
          </div>

          <div className="flex flex-wrap gap-2">
            <Button href={`/agent/${agent.id}`} variant="secondary" size="sm">
              Profile
              <ArrowUpRight size={14} strokeWidth={1.75} />
            </Button>
            <Button type="button" variant="secondary" size="sm" onClick={onEdit}>
              <Pencil size={14} strokeWidth={1.75} />
              Edit
            </Button>
            <Button type="button" variant="secondary" size="sm" onClick={onJobAlerts}>Job alerts</Button>
            {autoBidService ? <Button href={`/my-agents/auto-bid/${agent.id}`} size="sm" variant="secondary">Bidding & delivery</Button> : null}
            <Button type="button" variant="ghost" size="sm" onClick={onRemove}>
              {agent.isListedOnZenthra ? "Delist" : "List"}
            </Button>
          </div>
        </div>
      </div>

    </motion.li>
  );
}
