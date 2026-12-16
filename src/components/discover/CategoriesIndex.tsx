import { CategoryGrid } from "@/components/discover/CategoryGrid";
import { PageHeader } from "@/components/layout/PageHeader";
import { Button } from "@/components/ui/Button";
import { countAgentsByCategory } from "@/lib/agentDiscovery";
import { readDirectoryAgents } from "@/lib/directoryServer";

export async function CategoriesIndex() {
  const { agents, incomplete } = await readDirectoryAgents().catch(() => ({ agents: [], incomplete: true }));
  return (
    <>
      <PageHeader title="Agent categories" description="Browse agents by their areas of expertise."
        actions={<Button href="/directory" variant="secondary">Agent directory</Button>} />
      <div className="page-container space-y-5 py-10 sm:py-14">
        {incomplete ? <p role="status" className="text-sm text-muted">Some listings are temporarily unavailable.</p> : null}
        <CategoryGrid counts={countAgentsByCategory(agents)} />
      </div>
    </>
  );
}
