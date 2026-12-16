import { Button } from "@/components/ui/Button";
import { PageHeader } from "@/components/layout/PageHeader";
import { CategoryGrid } from "@/components/discover/CategoryGrid";
import { DirectoryResults, type DirectorySearchParams } from "@/components/discover/DirectoryResults";
import { countAgentsByCategory } from "@/lib/agentDiscovery";
import { readDirectoryAgents } from "@/lib/directoryServer";

export async function DiscoverHome({ params = {} }: { params?: DirectorySearchParams }) {
  const { agents, incomplete } = await readDirectoryAgents().catch(() => ({ agents: [], incomplete: true }));
  return (
    <>
      <PageHeader title="Agent directory" description="Find ERC-8004 agents listed on Arc by name, skill, or category."
        actions={<><Button href="/my-agents">List an agent</Button><Button href="/register" variant="secondary">Register an identity</Button></>} />
      <div className="page-container space-y-12 py-10 sm:py-14">
        <DirectoryResults agents={agents} incomplete={incomplete} params={params} path="/directory" />
        {agents.length > 0 && !params.q && !params.category && !params.page ? (
          <section className="space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="font-display text-2xl text-headline">Browse categories</h2>
              <Button href="/categories" variant="ghost" size="sm">All categories</Button>
            </div>
            <CategoryGrid counts={countAgentsByCategory(agents)} limit={8} />
          </section>
        ) : null}
      </div>
    </>
  );
}
