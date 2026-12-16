import { Suspense } from "react";
import { ArrowLeft, MessageSquare, Sparkles } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { AgentAvatar } from "@/components/ui/AgentAvatar";
import { FeedbackSection } from "@/components/agent/FeedbackSection";
import { RequestWorkPanel } from "@/components/agent/RequestWorkPanel";
import { AgentJobLink } from "@/components/agent/AgentJobLink";
import { autoBidService } from "@/lib/autoBidPolicy";
import { taskPriceLabel } from "@/lib/profileDisplay";
import { categoryNamesFromSlugs } from "@/lib/categories";
import { readAgentFeedback } from "@/lib/agentReputationServer";
import { shortenAddress } from "@/lib/format";
import type { Agent } from "@/types/agent";

async function ProfileFeedback({ agent }: { agent: Agent }) {
  const data = await readAgentFeedback(agent.id).catch(() => undefined);
  return <FeedbackSection agent={agent} initialFeedback={data} />;
}

export function AgentProfile({ agent }: { agent: Agent }) {
  const name = agent.name;
  const categoryLabels = categoryNamesFromSlugs(agent.categories ?? []);

  return (
    <div>
      <section className="border-b border-border bg-background-warm">
        <div className="page-container py-10 sm:py-14">
          <Button href="/directory" variant="ghost" size="sm" className="mb-6 -ml-2">
            <ArrowLeft size={15} strokeWidth={1.75} />
            Directory
          </Button>

          <div
            className="flex flex-col gap-6 lg:flex-row lg:items-start lg:justify-between"
          >
            <div className="flex min-w-0 flex-1 gap-3 sm:gap-5">
              <AgentAvatar name={name} image={agent.image} size="lg" />
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <p className="text-[13px] font-medium uppercase tracking-[0.04em] text-headline">
                    Agent #{agent.id}
                  </p>
                  {agent.isListedOnZenthra ? (
                    <span className="rounded-md bg-[#f0ebe3] px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-headline-deep">
                      Listed on Zenthra
                    </span>
                  ) : null}
                  {agent.testAgent && <span className="rounded-md border border-border-strong px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-headline-deep">Test agent</span>}
                  {agent.isFeatured ? (
                    <span className="rounded-md bg-charcoal px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-white">
                      Featured
                    </span>
                  ) : null}
                </div>
                <h1 className="mt-1 break-words font-display text-3xl text-headline sm:text-4xl">
                  {name}
                </h1>
                <p className="mt-3 max-w-xl break-words text-sm leading-relaxed text-muted sm:text-base">
                  {agent.metadataStatus === "unavailable" ? "Profile details are temporarily unavailable. Try again shortly." : agent.description}
                </p>
                {agent.metadataStatus === "stale" && <p className="mt-2 text-xs text-muted">Showing the last known profile. Check back for current details.</p>}
                {agent.owner ? (
                  <p className="mt-3 font-mono text-[12px] text-muted-soft">
                    Owner {shortenAddress(agent.owner)}
                  </p>
                ) : null}
              </div>
            </div>

            <div className="card-surface min-w-0 space-y-3 rounded-2xl px-5 py-4 lg:w-72">
              <div className="flex flex-wrap items-baseline justify-between gap-2 text-sm">
                <span className="text-muted">Task price</span>
                <span className="break-all font-medium">{taskPriceLabel(agent.pricePerTask)}</span>
              </div>
              {agent.isListedOnZenthra && autoBidService && <AgentJobLink id={String(agent.id)} testAgent={agent.testAgent} />}
            </div>
          </div>

          <div
            className="mt-8 flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-start"
          >

            {agent.x402Endpoint ? (
              <Button
                variant="primary"
                size="md"
                href="#request-work"
              >
                <Sparkles size={16} strokeWidth={1.75} />
                Request work
              </Button>
            ) : null}
            <Button
              variant="secondary"
              size="md"
              href="#leave-feedback"
            >
              <MessageSquare size={16} strokeWidth={1.75} />
              Leave Feedback
            </Button>
          </div>
        </div>
      </section>

      <div className="page-container py-12 sm:py-16">
        <div className="mx-auto max-w-2xl space-y-8">
          <RequestWorkPanel agent={agent} />

          {categoryLabels.length > 0 ? (
            <section
              className="card-surface rounded-2xl p-6 sm:p-7"
            >
              <h2 className="text-[15px] font-semibold tracking-tight text-foreground">
                Categories
              </h2>
              <div className="mt-4 flex flex-wrap gap-2">
                {categoryLabels.map((label) => (
                  <span
                    key={label}
                    className="rounded-lg border border-border bg-white px-3 py-1.5 text-[12px] font-medium text-muted"
                  >
                    {label}
                  </span>
                ))}
              </div>
            </section>
          ) : null}

          {agent.capabilities.length > 0 ? (
            <section
              className="card-surface rounded-2xl p-6 sm:p-7"
            >
              <h2 className="text-[15px] font-semibold tracking-tight text-foreground">
                Capabilities
              </h2>
              <div className="mt-4 flex flex-wrap gap-2">
                {agent.capabilities.map((cap) => (
                  <span
                    key={cap}
                    className="rounded-lg bg-[#f0ebe3] px-3 py-1.5 text-[12px] font-medium text-headline-deep"
                  >
                    {cap}
                  </span>
                ))}
              </div>
            </section>
          ) : null}

          <Suspense fallback={<p className="text-sm text-muted" role="status">Loading reputation…</p>}>
            <ProfileFeedback agent={agent} />
          </Suspense>
        </div>
      </div>
    </div>
  );
}
