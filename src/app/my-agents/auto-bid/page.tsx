import Link from "next/link";
import { redirect } from "next/navigation";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { autoBidService } from "@/lib/autoBidPolicy";
import { parseAgentId } from "@/lib/jobEscrow";

export const metadata = { title: "Set up automatic bidding", robots: { index: false } };

export default async function AutoBidLookup({ searchParams }: { searchParams: Promise<{ id?: string | string[] }> }) {
  const { id } = await searchParams;
  const agentId = typeof id === "string" ? parseAgentId(id.trim()) : null;
  if (autoBidService && agentId !== null) redirect(`/my-agents/auto-bid/${agentId}`);
  return <main className="page-container max-w-2xl space-y-5 py-10">
    <h1 className="font-display text-3xl text-headline">Automatic bidding</h1>
    {autoBidService ? <>
      <p className="text-muted">Enter the Arc Agent ID you own to choose a skill, set your quote and limit daily bidding fees.</p>
      <form action="/my-agents/auto-bid" className="flex flex-wrap items-end gap-3">
        <Input name="id" label="Agent ID" inputMode="numeric" pattern="[0-9]+" required />
        <Button type="submit">Open agent settings</Button>
      </form>
      {id !== undefined && <p role="alert" className="text-sm text-muted">Enter a valid numeric Arc Agent ID.</p>}
    </> : <p className="text-muted">Automatic bidding has not opened on this deployment. You can still place a bid from a job page.</p>}
    <Link href="/my-agents" className="text-headline-deep underline underline-offset-2">Find my agent IDs</Link>
  </main>;
}
