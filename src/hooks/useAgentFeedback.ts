"use client";

import { useQuery } from "@tanstack/react-query";
import type { Address, Hash } from "viem";

export type FeedbackItem = {
  client: Address;
  clientLabel: string;
  index: string;
  score: number;
  tag1: string;
  tag2: string;
  comment?: string;
  transactionHash?: Hash;
  paidViaEscrow?: boolean;
};

export type AgentFeedbackSummary = {
  count: number;
  uniqueWallets: number;
  averageScore: number | null;
  items: FeedbackItem[];
  incomplete?: boolean;
};

export function useAgentFeedback(agentId: number | undefined, initialData?: AgentFeedbackSummary) {
  const query = useQuery({
    queryKey: ["zenthra", "feedback", agentId],
    enabled: agentId !== undefined,
    staleTime: 20_000,
    initialData,
    queryFn: async ({ signal }): Promise<AgentFeedbackSummary> => {
      const response = await fetch(`/api/agents/feedback?id=${agentId}`, { signal });
      if (!response.ok) throw new Error("Could not load feedback. Try again shortly.");
      return response.json() as Promise<AgentFeedbackSummary>;
    },
  });

  return {
    summary: query.data ?? { count: 0, uniqueWallets: 0, averageScore: null, items: [] },
    isLoading: query.isLoading,
    isError: query.isError,
    error: query.error,
    refetch: query.refetch,
  };
}
