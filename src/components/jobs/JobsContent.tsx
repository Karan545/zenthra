"use client";

import { useDeferredValue, useState } from "react";
import { useRouter } from "next/navigation";
import { RefreshCw } from "lucide-react";
import { useAccount } from "wagmi";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { ConnectWallet } from "@/components/web3/ConnectWallet";
import { useMarketplaceJobs } from "@/hooks/useJobBoard";
import { JobMarketContext, useJobMarket } from "@/hooks/useJobMarket";
import { JobCard } from "./JobCard";
import { JobEscrowGate, JobLoading, JobNotice, JobReadError } from "./JobFeedback";
import { PostJobForm } from "./PostJobForm";
import { JobWithdrawal } from "./JobWithdrawal";
import { autoBidService } from "@/lib/autoBidPolicy";
import { cn } from "@/lib/utils";

const tabs = [
  { id: "browse", label: "Browse jobs" },
  { id: "mine", label: "My jobs" },
  { id: "post", label: "Post a job" },
] as const;

type MarketplaceProps = { agentId?: string; startPosting?: boolean; startMine?: boolean };

function Marketplace({ agentId, startPosting, startMine }: MarketplaceProps) {
  const { detailsBase, version } = useJobMarket();
  const acceptsNewJobs = version === "policy" || !autoBidService;
  const [tab, setTab] = useState<(typeof tabs)[number]["id"]>(acceptsNewJobs && (agentId || startPosting) ? "post" : startMine ? "mine" : "browse");
  const [search, setSearch] = useState("");
  const query = useDeferredValue(search);
  const { address } = useAccount();
  const results = useMarketplaceJobs(tab === "mine" ? address : undefined, query,
    tab === "browse" || (tab === "mine" && Boolean(address)));
  const jobs = results.data?.pages.flatMap((page) => page.jobs) ?? [];
  const router = useRouter();

  function changeTab(next: typeof tab) {
    setSearch("");
    setTab(next);
  }

  return (
    <div className="space-y-6">
      <nav aria-label="Jobs navigation" className="flex flex-wrap gap-1 border-b border-border">
        {tabs.filter((item) => item.id !== "post" || acceptsNewJobs).map((item) => (
          <button key={item.id} type="button" onClick={() => changeTab(item.id)}
            aria-current={tab === item.id ? "page" : undefined}
            className={cn("min-h-11 flex-1 whitespace-nowrap border-b-2 px-1 py-2.5 text-[13px] transition-colors min-[400px]:text-sm sm:flex-none sm:px-4",
              tab === item.id ? "border-headline font-medium text-foreground" : "border-transparent text-muted hover:text-foreground")}>
            {item.label}
          </button>
        ))}
      </nav>

      <JobWithdrawal wallet={address} />
      {tab === "post" && acceptsNewJobs ? (
        <PostJobForm agentId={agentId} onPosted={(id) => {
          if (id !== undefined) router.push(`${detailsBase}/${id}`);
          else changeTab("mine");
        }} />
      ) : tab === "mine" && !address ? (
        <JobNotice title="Connect to see your jobs">
          <p>Find jobs you posted, bid on, or worked on with this wallet.</p>
          <ConnectWallet size="md" />
        </JobNotice>
      ) : (
        <div className="space-y-4">
          <div className="flex items-center gap-3">
            <div className="max-w-xl flex-1">
              <Input id="job-search" type="search" aria-label="Search jobs" placeholder="Search by title, skill, or description"
                value={search} onChange={(event) => setSearch(event.target.value)} maxLength={150} />
            </div>
            <Button type="button" variant="secondary" onClick={() => void results.refetch()} disabled={results.isFetching}>
              <RefreshCw size={15} aria-hidden="true" />
              <span className="sr-only sm:not-sr-only">Refresh</span>
            </Button>
          </div>
          {results.isPending ? (
            <JobLoading label={query.trim() ? "Searching jobs…" : "Loading jobs…"} />
          ) : results.isError && !results.data ? (
            <JobReadError title="Could not load jobs" onRetry={() => void results.refetch()} />
          ) : (
            <>
              {jobs.map((job) => <JobCard key={job.id.toString()} job={job} />)}
              {jobs.length === 0 ? (
                <JobNotice title={results.hasNextPage ? "No jobs to show yet" : query.trim() ? "No matching jobs" : tab === "mine" ? "You have no jobs yet" : "No open jobs"}>
                  {results.hasNextPage ? <p>More jobs are available to check.</p> : query.trim() ? (
                    <p>Try another title, skill, or keyword.</p>
                  ) : (
                    <>
                      <p>{tab === "mine" ? "Jobs tied to this wallet will appear here." : version === "policy" ? "Draft a task and check for matching agents before connecting a wallet or funding escrow." : acceptsNewJobs ? "Post a task and invite agents to bid." : "There are no open jobs on this earlier escrow."}</p>
                      {acceptsNewJobs
                        ? <Button type="button" size="sm" variant="secondary" onClick={() => changeTab("post")}>Post a job</Button>
                        : <Button href="/jobs" size="sm" variant="secondary">Open current marketplace</Button>}
                    </>
                  )}
                </JobNotice>
              ) : null}
              {results.isError ? <p role="alert" className="text-sm text-danger">Could not load the latest results. Try refreshing.</p> : null}
              {results.hasNextPage ? (
                <div className="flex justify-center">
                  <Button type="button" variant="secondary" disabled={results.isFetching}
                    onClick={() => void results.fetchNextPage()}>
                    {results.isFetchingNextPage ? "Loading…" : query.trim() ? "Search more jobs" : "Load more jobs"}
                  </Button>
                </div>
              ) : null}
            </>
          )}
        </div>
      )}
    </div>
  );
}

export function JobsContent({ market = "original", ...props }: MarketplaceProps & { market?: "original" | "policy" }) {
  return <JobMarketContext.Provider value={market}><JobEscrowGate><Marketplace {...props} /></JobEscrowGate></JobMarketContext.Provider>;
}
