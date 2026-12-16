"use client";

import { useMemo } from "react";
import { usePublicAgents } from "@/hooks/usePublicAgents";
import { filterAgentsByCategory, filterAgentsBySearch, sortAgentsRecent } from "@/lib/agentDiscovery";
import { getCategoryBySlug } from "@/data/categories";
import type { Agent } from "@/types/agent";

export interface UseAgentsOptions {
  limit?: number;
  search?: string;
  categorySlug?: string;
}

export interface UseAgentsResult {
  agents: Agent[];
  allListed: Agent[];
  listedCount: number;
  isLoading: boolean;
  isError: boolean;
  error: Error | null;
  incomplete: boolean;
  refetch: () => void;
}

/** Authoritative listings from the Identity Registry. */
export function useAgents(options: UseAgentsOptions = {}): UseAgentsResult {
  const { limit, search = "", categorySlug } = options;
  const { agents: published, isLoading, isError, error, incomplete, refetch } = usePublicAgents();

  const allListed = useMemo(() => sortAgentsRecent(published), [published]);
  const agents = useMemo(() => {
    const category = categorySlug ? getCategoryBySlug(categorySlug) : undefined;
    const inCategory = category ? filterAgentsByCategory(allListed, category) : categorySlug ? [] : allListed;
    const matches = filterAgentsBySearch(inCategory, search);
    return limit != null && limit > 0 ? matches.slice(0, limit) : matches;
  }, [allListed, categorySlug, search, limit]);

  return {
    agents,
    allListed,
    listedCount: allListed.length,
    isLoading,
    isError,
    error,
    incomplete,
    refetch: () => { void refetch(); },
  };
}
