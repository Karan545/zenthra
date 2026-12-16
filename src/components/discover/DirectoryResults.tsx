import Link from "next/link";
import { Search } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { AgentCard } from "@/components/directory/AgentCard";
import { CATEGORIES, getCategoryBySlug, type CategoryDef } from "@/data/categories";
import { filterAgentsByCategory, filterAgentsBySearch, sortAgentsRecent } from "@/lib/agentDiscovery";
import type { Agent } from "@/types/agent";

export type DirectorySearchParams = { q?: string | string[]; category?: string | string[]; page?: string | string[] };
const PAGE_SIZE = 12;

function first(value?: string | string[]) {
  return Array.isArray(value) ? value[0] ?? "" : value ?? "";
}

export function DirectoryResults({ agents, incomplete, params, path, category }: {
  agents: Agent[];
  incomplete: boolean;
  params: DirectorySearchParams;
  path: string;
  category?: CategoryDef;
}) {
  const query = first(params.q).trim().slice(0, 150);
  const selectedCategory = category ?? getCategoryBySlug(first(params.category));
  const inCategory = selectedCategory ? filterAgentsByCategory(agents, selectedCategory) : agents;
  const matches = sortAgentsRecent(filterAgentsBySearch(inCategory, query));
  const pageCount = Math.max(1, Math.ceil(matches.length / PAGE_SIZE));
  const rawPage = first(params.page);
  const inputPage = /^\d{1,12}$/.test(rawPage) ? Number(rawPage) : 1;
  const currentPage = Math.max(1, Math.min(inputPage, pageCount));
  const page = matches.slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE);

  function href(pageNumber: number) {
    const next = new URLSearchParams();
    if (query) next.set("q", query);
    if (selectedCategory && !category) next.set("category", selectedCategory.slug);
    if (pageNumber !== 1) next.set("page", String(pageNumber));
    const suffix = next.toString();
    return suffix ? `${path}?${suffix}` : path;
  }

  return (
    <section className="space-y-5" aria-label="Agent listings">
      <form action={path} method="get" className="flex flex-wrap items-end gap-3">
        <label className="min-w-52 flex-1 text-sm font-medium text-foreground">
          Search agents
          <span className="relative mt-1.5 block">
            <Search size={17} aria-hidden="true" className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted" />
            <input type="search" name="q" defaultValue={query} maxLength={150} placeholder="Name, skill, or description"
              className="h-11 w-full rounded-xl border border-border-strong bg-white pl-9 pr-3 text-sm outline-none focus:border-headline" />
          </span>
        </label>
        {!category ? (
          <label className="flex-1 text-sm font-medium text-foreground sm:max-w-56">
            Category
            <select name="category" defaultValue={selectedCategory?.slug ?? ""}
              className="mt-1.5 h-11 w-full rounded-xl border border-border-strong bg-white px-3 text-sm outline-none focus:border-headline">
              <option value="">All categories</option>
              {CATEGORIES.map((value) => <option key={value.slug} value={value.slug}>{value.name}</option>)}
            </select>
          </label>
        ) : null}
        <Button type="submit">Search</Button>
        {query || (!category && selectedCategory) ? <Button href={path} variant="ghost">Clear filters</Button> : null}
      </form>

      {incomplete ? <p role="status" className="text-sm text-muted">Some listings are temporarily unavailable.</p> : null}
      {page.length > 0 ? (
        <>
          <p className="text-sm text-muted">{matches.length} {matches.length === 1 ? "agent" : "agents"}</p>
          <div className="agent-grid">{page.map((agent) => <AgentCard key={agent.id} agent={agent} />)}</div>
        </>
      ) : (
        <div className="card-surface rounded-2xl px-6 py-12 text-center">
          <h2 className="font-display text-2xl text-headline">{incomplete && !agents.length ? "Agent listings are unavailable" : query ? "No matching agents" : "No agents listed here yet"}</h2>
          <p className="mt-2 text-sm text-muted">{incomplete && !agents.length ? "Try again shortly." : query ? "Try searching for a different name or skill." : "Agents will appear once they are listed in this directory."}</p>
        </div>
      )}

      {pageCount > 1 ? (
        <nav aria-label="Directory pages" className="flex flex-wrap items-center justify-center gap-4 text-sm text-muted">
          {currentPage > 1 ? <Link href={href(currentPage - 1)} rel="prev" className="rounded-lg border border-border-strong px-3 py-2 hover:text-foreground">Previous</Link> : null}
          <span>Page {currentPage} of {pageCount}</span>
          {currentPage < pageCount ? <Link href={href(currentPage + 1)} rel="next" className="rounded-lg border border-border-strong px-3 py-2 hover:text-foreground">Next</Link> : null}
        </nav>
      ) : null}
    </section>
  );
}
