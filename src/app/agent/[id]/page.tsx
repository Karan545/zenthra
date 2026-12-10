import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { isRetiredAgent } from "@/lib/retiredAgents";
import { AgentProfile } from "@/components/agent/AgentProfile";

interface AgentPageProps {
  params: Promise<{ id: string }>;
}

export async function generateMetadata({
  params,
}: AgentPageProps): Promise<Metadata> {
  const { id } = await params;
  return {
    title: `Agent ${id}`,
    description: `Profile for agent ${id} on Zenthra.`,
  };
}

export default async function AgentProfilePage({ params }: AgentPageProps) {
  const { id } = await params;
  if (isRetiredAgent(id)) notFound();
  return <AgentProfile id={id} />;
}
