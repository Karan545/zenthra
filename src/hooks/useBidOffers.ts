"use client";

import { useInfiniteQuery } from "@tanstack/react-query";
import { useAccount } from "wagmi";
import { availableOffers, type BidPreview } from "@/lib/bidEligibility";

export function useBidOffers(agentId?: string, enabled = true) {
  const { address } = useAccount();
  const query = useInfiniteQuery({
    queryKey: ["automatic-bid-offers", agentId],
    enabled,
    initialPageParam: 0,
    queryFn: async ({ pageParam, signal }): Promise<BidPreview> => {
      const filter = agentId ? "agentId=" + agentId : "page=" + pageParam;
      const response = await fetch("/api/v2/jobs/availability?" + filter, { signal, cache: "no-store" });
      if (!response.ok) throw Error("Could not check automatic bids.");
      return response.json();
    },
    getNextPageParam: page => page.nextPage,
    refetchInterval: 30_000,
    retry: false,
  });
  const pages = query.data?.pages ?? [];
  // Recheck time on submit in case a sleeping tab just woke up.
  function current() {
    const now = Math.floor(Date.now() / 1000);
    const failed = query.isError || pages.some(page => Math.abs(now - page.checkedAt) > 60);
    const offers = failed ? [] : pages.flatMap(page => availableOffers(page, address ?? "", now));
    return { failed, offers: [...new Map(offers.map(o => [o.agentId, o])).values()] };
  }
  return { query, current, ...current(),
    partial: pages.some(page => page.incomplete) || query.hasNextPage };
}
