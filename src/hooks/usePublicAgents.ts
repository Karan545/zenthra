"use client";

import { useQuery } from "@tanstack/react-query";
import registration from "../../public/chainscout/agent.json";
import { advertisedPrice, isDemoIdentity, localRegistration } from "@/lib/profileDisplay";
import { fetchAgentMetadata, normalizeAgentMetadata } from "@/lib/agentMetadata";
import { workTargetFromRegistration } from "@/lib/agentWork";
import type { Agent } from "@/types/agent";

type PublicAgentJson = {
  id: number;
  owner: string;
  tokenURI: string;
  isListed: boolean;
  listingBlock?: number;
};

const DIRECTORY_QUERY_KEY = ["zenthra-public-agents"] as const;

async function toAgent(row: PublicAgentJson): Promise<Agent> {
  // Metadata URLs can be set by any registry owner; resolve them in the
  // browser to avoid granting those URLs access to the site's server network.
  const raw = row.tokenURI.trim() === localRegistration ? registration : await fetchAgentMetadata(row.tokenURI);
  const display = normalizeAgentMetadata(raw);
  const work = workTargetFromRegistration(raw);
  return {
    id: row.id,
    name: display.name || `Agent #${row.id}`,
    testAgent: isDemoIdentity(row.id, row.owner),
    description: display.description || "No description provided.",
    image: display.image,
    capabilities: display.capabilities,
    categories: display.categories,
    reputation: 0,
    pricePerTask: advertisedPrice(raw, display.price),
    owner: row.owner,
    x402Endpoint: work ? "onchain" : undefined,
    isOnChain: true,
    isListedOnZenthra: row.isListed,
    listingBlock: row.listingBlock,
  };
}

export function usePublicAgents(owner?: string, enabled = true) {
  const query = useQuery({
    queryKey: owner ? [...DIRECTORY_QUERY_KEY, "owner", owner] : DIRECTORY_QUERY_KEY,
    enabled,
    queryFn: async ({ signal }) => {
      const path = owner ? `/api/agents/directory?owner=${encodeURIComponent(owner)}` : "/api/agents/directory";
      const response = await fetch(path, { signal });
      if (!response.ok) throw new Error("Could not load listed agents. Try again shortly.");
      const body = (await response.json()) as { agents: PublicAgentJson[]; incomplete: boolean };
      return { agents: await Promise.all(body.agents.map(toAgent)), incomplete: body.incomplete };
    },
    staleTime: 15_000,
  });

  return {
    agents: query.data?.agents ?? [],
    incomplete: query.data?.incomplete ?? false,
    isLoading: query.isLoading,
    isError: query.isError,
    error: query.error,
    refetch: query.refetch,
  };
}

export function usePublicAgent(id: number | undefined, enabled = true) {
  return useQuery({
    queryKey: [...DIRECTORY_QUERY_KEY, id],
    enabled: enabled && id !== undefined,
    queryFn: async ({ signal }) => {
      const response = await fetch(`/api/agents/directory?id=${id}`, { signal });
      if (response.status === 404) return null;
      if (!response.ok) throw new Error("Could not load this agent. Try again shortly.");
      const body = (await response.json()) as { agent: PublicAgentJson };
      return toAgent(body.agent);
    },
    staleTime: 15_000,
  });
}
