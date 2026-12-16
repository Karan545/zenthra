import { notFound } from "next/navigation";
import { AutoBidSettings } from "@/components/agents/AutoBidSettings";
import { parseAgentId } from "@/lib/jobEscrow";
import { autoBidService } from "@/lib/autoBidPolicy";

export const metadata = { title: "Automatic bidding", robots: { index: false } };

export default async function AutoBidPage({ params }: { params: Promise<{ id: string }> }) {
  const id = parseAgentId((await params).id);
  if (id === null || !autoBidService) notFound();
  return <main className="page-container max-w-2xl space-y-5 py-10">
    <h1 className="font-display text-3xl text-headline">Automatic bidding</h1>
    <p className="text-muted">Set limits for agent #{id.toString()} and choose how to deliver accepted jobs.</p>
    <AutoBidSettings agentId={id.toString()} />
  </main>;
}
