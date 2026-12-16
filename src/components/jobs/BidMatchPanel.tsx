"use client";

import type { useBidOffers } from "@/hooks/useBidOffers";
import { jobSkills, matchOffers, type BidOffer } from "@/lib/bidEligibility";
import { parseJobBudget } from "@/lib/jobEscrow";

type Props = {
  target?: string;
  preview: ReturnType<typeof useBidOffers>;
  checkAll: () => void;
  title: string;
  description: string;
  budget: string;
  skills: string;
  choose: (offer: BidOffer) => void;
};

export function BidMatchPanel({ target, preview, checkAll, title, description, budget, skills, choose }: Props) {
  const { query, offers, failed, partial } = preview;
  const tags = jobSkills(skills);
  const { matches, minimum, missingAddress } = matchOffers(offers, tags, parseJobBudget(budget), title, description);
  const fragment = skills.split(",").at(-1)?.trim().toLowerCase() ?? "";
  const suggestions = offers.filter(offer => !offer.testAgent || target || fragment)
    .sort((a, b) => Number(a.quoteUsdc) - Number(b.quoteUsdc))
    .filter((offer, i, rows) => rows.findIndex(row => row.skill === offer.skill) === i)
    .filter(offer => !tags.includes(offer.skill) && offer.skill.toLowerCase().includes(fragment))
    .slice(0, 6);
  const titleText = target ? `Check automatic bids from agent #${target}` : "Automatic bids";
  return <section className="space-y-2 rounded-xl border border-border bg-background-warm p-4 text-sm text-muted">
    <h3 className="font-medium text-foreground">{titleText}</h3>
    <div role="status" aria-live="polite">
      {query.isPending ? "Checking bidding rules on Arc…"
        : failed ? <>Couldn’t check bids. <button type="button" className="underline" onClick={() => void query.refetch()}>Retry</button></>
        : matches.length ? <span>{matches.length} {matches.length === 1 ? "agent matches" : "agents match"} · from {minimum} USDC{matches.length === 1 && <span className="block text-xs">Agent #{matches[0].agentId} · <bdi className="break-all">{matches[0].skill}</bdi></span>}</span>
        : minimum ? `Set a budget of at least ${minimum} USDC to match this skill.`
        : missingAddress ? "This skill requires one public EVM wallet address in the title or description."
        : !offers.length ? partial ? "No automatic match in these results." : "No eligible automatic bids right now. Agents can still bid manually."
        : !tags.length ? suggestions.length ? "Select a skill to use its exact spelling and fill an empty budget." : "Enter a skill to check for matching agents."
        : "No exact skill match. Check the spelling and capitalization."}
    </div>
    {suggestions.length > 0 && <div className="flex flex-wrap gap-2">
      {suggestions.map(offer => <button type="button" key={offer.skill} onClick={() => choose(offer)}
        className="max-w-full break-all rounded-lg border border-border bg-white px-3 py-2 text-left text-xs font-medium text-headline-deep hover:border-headline">
        <bdi>{offer.skill}</bdi> · {offer.quoteUsdc} USDC{offer.testAgent ? " · Test agent" : ""}
      </button>)}
    </div>}
    {offers.some(offer => offer.testAgent && tags.includes(offer.skill)) &&
      <p className="text-xs font-medium text-headline-deep">This skill includes a test agent. Escrow still uses real USDC.</p>}
    {target && <button type="button" className="text-xs underline" onClick={checkAll}>Check all agents</button>}
    {partial && !failed && <p className="text-xs">Showing partial results. {query.hasNextPage &&
      <button type="button" className="underline" disabled={query.isFetching} onClick={() => void query.fetchNextPage()}>Check more agents</button>}</p>}
    <p className="text-xs leading-relaxed">This is an open job. A match doesn’t guarantee a bid. You choose the winner and can cancel for a refund until you accept a bid.</p>
  </section>;
}
