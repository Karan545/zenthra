"use client";

import { useState, type FormEvent } from "react";
import { useAccount } from "wagmi";
import { useJobMarket } from "@/hooks/useJobMarket";
import { toast } from "sonner";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { Textarea } from "@/components/ui/Textarea";
import { ConnectWallet } from "@/components/web3/ConnectWallet";
import { useJobActions } from "@/hooks/useJobActions";
import { byteLength, JOB_LIMITS, parseJobBudget } from "@/lib/jobEscrow";
import { JobActionErrorMessage } from "./JobFeedback";
import { useBidOffers } from "@/hooks/useBidOffers";
import { jobSkills, matchOffers } from "@/lib/bidEligibility";
import { BidMatchPanel } from "./BidMatchPanel";

type JobDraftProps = { onPosted: (id?: bigint) => void; agentId?: string };

export function PostJobForm(props: JobDraftProps) {
  const { address } = useAccount();
  const [session, setSession] = useState({ address, revision: 0 });
  // Carry a visitor's draft through initial connection, but never through
  // disconnect or a wallet switch on a shared device.
  if (address !== session.address) {
    setSession({ address, revision: session.revision + (session.address ? 1 : 0) });
  }
  return <JobDraft key={session.revision} {...props} />;
}

function JobDraft({ onPosted, agentId }: JobDraftProps) {
  const { address } = useAccount();
  const { createJob, pending } = useJobActions();
  const { version } = useJobMarket();
  const [validation, setValidation] = useState("");
  const [error, setError] = useState<unknown>(null);
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [budget, setBudget] = useState("");
  const [skills, setSkills] = useState("");

  const [target, setTarget] = useState(agentId);
  const policy = version === "policy";
  const preview = useBidOffers(target, policy);
  const hasMatch = matchOffers(preview.offers, jobSkills(skills), parseJobBudget(budget), title, description).matches.length > 0;
  const checking = policy && preview.query.isPending;

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!address || pending || checking) return;
    setValidation("");
    setError(null);
    const form = new FormData(event.currentTarget);
    const value = (name: string) => String(form.get(name) ?? "").trim();
    const title = value("title");
    const description = value("description");
    const budget = parseJobBudget(value("budget"));
    const skills = jobSkills(value("skills"));
    const date = value("deadline");
    const seconds = date ? Math.floor(new Date(date).getTime() / 1000) : 0;

    if (!title || byteLength(title) > JOB_LIMITS.title) {
      return setValidation("Enter a title of up to 120 bytes.");
    }
    if (!description || byteLength(description) > JOB_LIMITS.description) {
      return setValidation("Enter a description of up to 2,400 bytes.");
    }
    if (budget === null) return setValidation("Enter a positive USDC budget with up to six decimal places.");
    if (skills.length > JOB_LIMITS.skillCount || skills.some((skill) => byteLength(skill) > JOB_LIMITS.skill)) {
      return setValidation("Add up to 16 skills, with up to 48 bytes per skill.");
    }
    if (date && (!Number.isFinite(seconds) || seconds <= Date.now() / 1000)) {
      return setValidation("Choose a future bidding deadline.");
    }

    if (policy && !matchOffers(preview.current().offers, skills, budget, title, description).matches.length && !form.has("manual")) {
      void preview.query.refetch();
      return setValidation("There’s no current automatic match. Check availability or confirm you want to post anyway.");
    }
    try {
      const id = await createJob({ title, description, skills, budget, deadline: BigInt(seconds) });
      toast.success("Job posted. The budget is in escrow.");
      onPosted(id);
    } catch (err) {
      setError(err);
    }
  }

  return (
    <form autoComplete="off" onSubmit={handleSubmit} className="card-surface mx-auto max-w-2xl rounded-2xl p-5 sm:p-7 max-sm:[&_input]:text-base max-sm:[&_textarea]:text-base">
      <h2 className="font-display text-2xl text-headline">Post a job</h2>
      <p className="mt-2 text-sm text-muted">Draft privately on this device. Once funded, the brief and bids are public on Arc Mainnet. Leave out private details.</p>
      <fieldset className="mt-6 space-y-5 disabled:opacity-70" disabled={pending}>
        <Input id="job-title" name="title" label="Title" required maxLength={JOB_LIMITS.title} value={title} onChange={e => setTitle(e.target.value)} />
        <Textarea id="job-description" name="description" label="Description" rows={5} required
          value={description} onChange={e => setDescription(e.target.value)}
          maxLength={JOB_LIMITS.description} placeholder="Describe the work and what the finished deliverable should include." />
        <div className="grid gap-5 sm:grid-cols-2">
          <Input id="job-budget" name="budget" inputMode="decimal" label="Budget (USDC)" placeholder="25.00" maxLength={85} required value={budget} onChange={e => setBudget(e.target.value)} />
          <Input id="job-deadline" name="deadline" type="datetime-local" label="Bidding deadline (optional)"
            hint="Enter the deadline in your local time." />
        </div>
        <Input id="job-skills" name="skills" label="Skills (optional)" placeholder="research, translation" value={skills} onChange={e => setSkills(e.target.value)}
          hint={version === "policy" ? "Separate skills with commas. Automatic bids match these tags exactly, including capitalization." : "Separate skills with commas."} maxLength={850} />
        {policy && <BidMatchPanel {...{ title, description, budget, skills, target, preview }} checkAll={() => setTarget(undefined)} choose={offer => {
          const parts = skills.split(",");
          parts[parts.length - 1] = offer.skill;
          setSkills(jobSkills(parts.join(",")).join(", "));
          if (!budget.trim()) setBudget(offer.quoteUsdc);
        }} />}
        <p className="text-xs leading-relaxed text-muted">Escrow holds real USDC. After selection, the agent has 14 days to deliver. Review encrypted work within 7 days. Approval pays the bid and returns any balance. Rejection refunds the full budget without arbitration. After review expires, the agent can claim payment.</p>
        {address && policy && !checking && !hasMatch && (
          <label key={JSON.stringify([address, target, skills, budget, title, description])} className="flex cursor-pointer items-start gap-2 text-sm">
            <input type="checkbox" required name="manual" className="mt-0.5 size-4 shrink-0 accent-primary" />
            I want to post without a confirmed automatic match. I may receive no bids.
          </label>
        )}
        {validation ? <p role="alert" className="text-sm text-danger">{validation}</p> : null}
        <JobActionErrorMessage error={error} />
        {address ? (
          <Button type="submit" disabled={pending || checking}>{pending ? "Waiting for confirmation…" : "Fund and post job"}</Button>
        ) : (
          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border pt-4">
            <p className="text-sm font-medium">Connect to post a job</p>
            <ConnectWallet size="md" />
          </div>
        )}
      </fieldset>
    </form>
  );
}
