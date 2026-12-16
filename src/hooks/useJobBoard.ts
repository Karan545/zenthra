"use client";

import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { isAddressEqual, zeroAddress, type Address } from "viem";
import { getArcPublicClient } from "@/lib/arcClient";
import { checkJobPage } from "@/lib/jobPageAccess";
import { checkJobEscrow, isJobBiddingOpen, JOB_LIMITS } from "@/lib/jobEscrow";
import { readChainScoutAccount } from "@/lib/chainscout/account";
import { useJobMarket } from "./useJobMarket";

const pageSize = 12;
const scanPages = 5;
const refreshInterval = 15_000;

export function useJobEscrowAvailability() {
  const { address, board, jobEscrowKey } = useJobMarket();
  return useQuery({
    queryKey: [...jobEscrowKey, "availability"],
    queryFn: () => checkJobEscrow(getArcPublicClient(), board.address),
    enabled: Boolean(address),
    staleTime: 60_000,
    retry: 1,
  });
}

export function useMarketplaceJobs(wallet: Address | undefined, search: string, enabled: boolean) {
  const { address, board, jobEscrowKey, version } = useJobMarket();
  const terms = search.toLowerCase().trim().split(/\s+/).filter(Boolean);
  return useInfiniteQuery({
    queryKey: [...jobEscrowKey, "jobs", wallet, terms],
    gcTime: 0,
    refetchInterval: refreshInterval,
    initialPageParam: { offset: BigInt(0), blockNumber: BigInt(0) },
    queryFn: async ({ pageParam, signal }) => {
      const client = getArcPublicClient();
      const { number: latest, timestamp } = await client.getBlock({ blockTag: "latest" });
      const blockNumber = pageParam.offset === BigInt(0) ? latest : pageParam.blockNumber;
      let offset = pageParam.offset;
      let hasMore = true;
      const jobs = [];

      // Skip expired jobs and scan beyond the first page for search matches.
      for (let page = 0; page < scanPages; page++) {
        signal.throwIfAborted();
        const ids = wallet
          ? await client.readContract({
            ...board, blockNumber, functionName: "getWalletJobIds", args: [wallet, offset, BigInt(pageSize)],
          })
          : await client.readContract({
            ...board, blockNumber, functionName: "getOpenJobIds", args: [offset, BigInt(pageSize)],
          });
        // Wallet indexes include unsuccessful bids. An older public page may now be closed.
        const visible = ids.length && (wallet || blockNumber !== latest)
          ? await checkJobPage(version, ids, wallet, signal)
          : { ids, blockNumber: latest };
        signal.throwIfAborted();
        const rows = await Promise.all(visible.ids.map(async (id) => ({
          ...await client.readContract({ ...board, blockNumber: visible.blockNumber, functionName: "getJob", args: [id] }),
          id,
        })));
        for (const job of rows) {
          const involved = wallet && (isAddressEqual(wallet, job.poster) || isAddressEqual(wallet, job.agent));
          if (!involved && !isJobBiddingOpen(job, timestamp)) continue;
          const text = [job.title, job.description, ...job.skills].join(" ").toLowerCase();
          if (terms.every((term) => text.includes(term))) jobs.push({ ...job, deliverable: "" });
        }
        offset += BigInt(ids.length);
        hasMore = ids.length === pageSize;
        if (!hasMore || jobs.length >= pageSize) break;
      }
      return { jobs, next: hasMore ? { offset, blockNumber } : undefined };
    },
    getNextPageParam: (page) => page.next,
    enabled: enabled && Boolean(address),
    staleTime: 15_000,
    refetchOnWindowFocus: false,
    retry: 1,
  });
}

export function useEscrowJob(id: bigint, wallet?: Address) {
  const { board, jobEscrowKey, version } = useJobMarket();
  return useQuery({
    queryKey: [...jobEscrowKey, "job", id.toString(), wallet],
    gcTime: 0,
    queryFn: async ({ signal }) => {
      const base = version === "policy" ? "/api/v2/jobs" : "/api/jobs";
      const response = await fetch(`${base}/${id}`, {
        method: "POST", cache: "no-store", signal,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ wallet }),
      });
      if (response.status === 404) return null;
      if (!response.ok) throw new Error("Could not check job availability.");
      const { blockNumber: snapshot } = await response.json();
      if (snapshot === null) return null;
      if (typeof snapshot !== "string" || !/^\d+$/.test(snapshot)) throw new Error("Invalid job snapshot.");
      const blockNumber = BigInt(snapshot);
      const client = getArcPublicClient();
      const [job, timing] = await Promise.all([
        client.readContract({ ...board, blockNumber, functionName: "getJob", args: [id] }),
        client.readContract({ ...board, blockNumber, functionName: "getJobTiming", args: [id] }),
      ]);
      signal.throwIfAborted();
      const poster = Boolean(wallet && isAddressEqual(wallet, job.poster));
      const winner = Boolean(wallet && isAddressEqual(wallet, job.agent));
      const account = wallet && !poster && !winner && !isAddressEqual(job.agent, zeroAddress)
        ? await readChainScoutAccount(client, job.agent, blockNumber) : null;
      const managed = wallet && account && account.agentId === job.agentId && isAddressEqual(wallet, account.controller)
        ? job.agent : undefined;
      const participant = poster || winner || Boolean(managed);
      if (!participant && !isJobBiddingOpen({ ...job, id })) return null;
      const deliverable = participant ? job.deliverable : "";
      return { job: { ...job, id, deliverable }, managed, deliveryDueAt: timing[0], reviewDueAt: timing[1] };
    },
    refetchInterval: refreshInterval,
    retry: 1,
  });
}

export function useEscrowBids(id: bigint, bidCount: bigint, wallet: Address | undefined, poster: boolean) {
  const { board, jobEscrowKey, version } = useJobMarket();
  return useQuery({
    queryKey: [...jobEscrowKey, "bids", id.toString(), bidCount.toString(), wallet, poster],
    gcTime: 0,
    queryFn: async ({ signal }) => {
      if (poster) {
        const proposals = await getArcPublicClient().readContract({
          ...board, functionName: "getBids", args: [id, BigInt(0), BigInt(JOB_LIMITS.bids)],
        });
        return { proposals, agentIds: proposals.map((bid) => bid.agentId) };
      }
      // Prospective bidders need only the IDs to prevent duplicate proposals.
      const base = version === "policy" ? "/api/v2/jobs" : "/api/jobs";
      const response = await fetch(`${base}/${id}`, { signal, cache: "no-store" });
      if (response.status === 404) return { proposals: [], agentIds: [] };
      if (!response.ok) throw new Error("Could not check bids.");
      const { bids }: { bids: { agentId: string }[] } = await response.json();
      return { proposals: [], agentIds: bids.map(({ agentId }) => BigInt(agentId)) };
    },
    enabled: Boolean(wallet) && bidCount > BigInt(0),
    retry: 1,
  });
}

export function usePendingJobWithdrawal(wallet: Address | undefined) {
  const { board, jobEscrowKey } = useJobMarket();
  return useQuery({
    queryKey: [...jobEscrowKey, "withdrawal", wallet],
    queryFn: () => getArcPublicClient().readContract({
      ...board, functionName: "pendingWithdrawals", args: [wallet ?? zeroAddress],
    }),
    enabled: Boolean(wallet),
    refetchInterval: refreshInterval,
    retry: 1,
  });
}
