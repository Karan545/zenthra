import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { AgentProfile } from "@/components/agent/AgentProfile";
import { Button } from "@/components/ui/Button";
import { parseDirectoryAgentId, readDirectoryAgent } from "@/lib/directoryServer";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

interface AgentPageProps {
  params: Promise<{ id: string }>;
}

export async function generateMetadata({ params }: AgentPageProps): Promise<Metadata> {
  const { id } = await params;
  const parsed = parseDirectoryAgentId(id);
  const agent = parsed === null ? null : await readDirectoryAgent(parsed).catch(() => null);
  if (!agent) return { title: "Agent profile", robots: { index: false, follow: true } };
  return {
    title: agent.name,
    description: agent.description.slice(0, 160),
    alternates: { canonical: `/agent/${agent.id}` },
    robots: agent.isListedOnZenthra ? undefined : { index: false, follow: true },
    openGraph: {
      title: agent.name, description: agent.description.slice(0, 160),
      images: agent.image?.startsWith("https://") ? [agent.image] : undefined,
    },
  };
}

export default async function AgentProfilePage({ params }: AgentPageProps) {
  const { id } = await params;
  const parsed = parseDirectoryAgentId(id);
  if (parsed === null) notFound();
  const agent = await readDirectoryAgent(parsed).catch(() => undefined);
  if (agent === undefined) {
    return (
      <div className="page-container py-16">
        <div className="card-surface rounded-2xl px-6 py-14 text-center">
          <h1 className="font-display text-3xl text-headline">Could not load this agent</h1>
          <p className="mt-2 text-sm text-muted">The Arc registry is temporarily unavailable.</p>
          <div className="mt-5 flex flex-wrap justify-center gap-3">
            <a href={`/agent/${parsed}`} className="rounded-xl border border-border-strong px-5 py-2.5 text-sm text-foreground">Try again</a>
            <Button href="/directory" variant="secondary">Agent directory</Button>
          </div>
        </div>
      </div>
    );
  }
  if (!agent) notFound();
  return <AgentProfile agent={agent} />;
}
