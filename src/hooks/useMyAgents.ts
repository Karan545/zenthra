"use client";

import { useCallback, useMemo } from "react";
import { useAccount, useReadContracts } from "wagmi";
import { useQueryClient } from "@tanstack/react-query";
import { identityRegistryAbi } from "@/config/abis";
import { identityRegistryAddress } from "@/config/contracts";
import { arcMainnet } from "@/config/chains";
import { usePublicAgents } from "@/hooks/usePublicAgents";
import { getRegisteredAgents } from "@/lib/localAgents";
import type { Agent } from "@/types/agent";

export type MyAgentRow = Agent & { source: "listed" | "registered" };

/** Current wallet ownership of site listings, including identities registered in another browser. */
export function useMyAgents() {
  const { address, isConnected } = useAccount();
  const queryClient = useQueryClient();
  const publicAgents = usePublicAgents(address, Boolean(address));
  const candidateRows = useMemo(() => {
    const priorRegistrations = getRegisteredAgents().filter((agent) =>
      agent.owner?.toLowerCase() === address?.toLowerCase() && /^[0-9]+$/.test(String(agent.id))
    );
    const knownIds = new Set(publicAgents.agents.map((agent) => agent.id));
    return priorRegistrations.filter((agent) => !knownIds.has(agent.id));
  }, [address, publicAgents.agents]);
  const owners = useReadContracts({
    contracts: candidateRows.map((agent) => ({
      address: identityRegistryAddress,
      abi: identityRegistryAbi,
      functionName: "ownerOf" as const,
      args: [BigInt(agent.id)] as const,
      chainId: arcMainnet.id,
    })),
    query: { enabled: isConnected && candidateRows.length > 0 },
  });
  const agents: MyAgentRow[] = useMemo(() => {
    if (!address) return [];
    const rows = new Map<number, MyAgentRow>();
    candidateRows.forEach((agent, index) => {
      const owner = owners.data?.[index]?.result;
      if (owner?.toLowerCase() !== address.toLowerCase()) return;
      rows.set(agent.id, { ...agent, owner: address, isListedOnZenthra: false, source: "registered" });
    });
    for (const agent of publicAgents.agents) {
      rows.set(agent.id, { ...agent, source: agent.isListedOnZenthra ? "listed" : "registered" });
    }
    return [...rows.values()].sort((a, b) => b.id - a.id);
  }, [address, candidateRows, owners.data, publicAgents.agents]);
  const refetchOwners = owners.refetch;
  const refetch = useCallback(() => {
    void queryClient.invalidateQueries({ queryKey: ["zenthra-public-agents"] });
    void refetchOwners();
  }, [queryClient, refetchOwners]);

  return {
    address, isConnected, agents,
    listedCount: agents.filter((agent) => agent.isListedOnZenthra).length,
    isLoading: isConnected && agents.length === 0 && (publicAgents.isLoading ||
      (candidateRows.length > 0 && owners.isLoading)),
    isError: publicAgents.isError && agents.length === 0,
    refetch,
  };
}
