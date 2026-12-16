import { createHash } from "node:crypto";
import { legacyJobsAbi, legacyJobsAddress } from "@/config/abis/legacyJobs";
import { isAddressEqual, type Address } from "viem";
import { byteLength, isJobBiddingOpen, parseAgentId, type EscrowJob } from "@/lib/jobEscrow";
import {
  getJobApiContext,
  isPublicJob,
  jobApiError,
  jobApiMetadata,
  jobApiResponse,
  jobApiWallet,
  readJobApiBody,
  JOB_STATUSES,
  serializeJob,
} from "./_server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export { getOptions as OPTIONS } from "./_server";

const PAGE_SIZE = 12;
const SCAN_LIMIT = 120;
const MAX_LIMIT = 50;
const DEFAULT_LIMIT = 20;
const ONE = BigInt(1);

type JobIndexContext = Awaited<ReturnType<typeof getJobApiContext>>;

function readFilters(params: URLSearchParams) {
  const walletValue = params.get("wallet");
  const wallet = walletValue !== null ? jobApiWallet(walletValue) : undefined;
  const status = params.get("status") ?? (wallet ? "all" : "open");
  if (status !== "all" && !JOB_STATUSES.some((value) => value === status)) {
    jobApiError(400, "invalid_status", "Select a valid job status.");
  }
  const limitText = params.get("limit") ?? String(DEFAULT_LIMIT);
  const limit = Number(limitText);
  if (!/^\d{1,2}$/.test(limitText) || limit < 1 || limit > MAX_LIMIT) {
    jobApiError(400, "invalid_limit", "Choose a page limit between 1 and 50.");
  }
  const query = params.get("q") ?? "";
  if (byteLength(query) > 200) jobApiError(400, "invalid_search", "Search supports up to 200 UTF-8 bytes.");
  const terms = query.normalize("NFKC").toLowerCase().trim().split(/\s+/u).filter(Boolean);
  const agentValue = params.get("agentId");
  const agentId = agentValue !== null ? parseAgentId(agentValue) : null;
  if (agentValue !== null && agentId === null) {
    jobApiError(400, "invalid_agent_id", "Use a valid ERC-8004 Agent ID.");
  }
  const filterKey = createHash("sha256").update(JSON.stringify([
    wallet,
    status,
    limit,
    terms,
    agentId?.toString(),
  ])).digest("hex");
  return { wallet, status, limit, terms, agentId, filterKey };
}

function readCursor(value: string | null, filterKey: string) {
  if (value === null) return null;
  if (!/^[A-Za-z0-9_-]{1,320}$/.test(value)) {
    return jobApiError(400, "invalid_cursor", "Use the nextCursor from a previous page.");
  }
  try {
    const decoded: unknown = JSON.parse(Buffer.from(value, "base64url").toString("utf-8"));
    if (Array.isArray(decoded) && decoded.length === 3 && decoded[2] === filterKey
      && typeof decoded[0] === "string" && typeof decoded[1] === "string") {
      const blockNumber = parseAgentId(decoded[0]);
      const offset = parseAgentId(decoded[1]);
      if (blockNumber !== null && offset !== null && blockNumber >= ONE && offset >= ONE) {
        return { blockNumber, offset };
      }
    }
  } catch {
    // Malformed tokens and tokens from a different query share the same error.
  }
  return jobApiError(400, "invalid_cursor", "Use the nextCursor with the same filters and limit.");
}

function jobIndex(
  { client, contract }: JobIndexContext,
  blockNumber: bigint,
  wallet: Address | undefined,
  status: string,
) {
  const options = { ...contract, blockNumber };
  if (wallet) {
    return {
      count: () => client.readContract({ ...options, functionName: "walletJobCount", args: [wallet] }),
      list: (offset: bigint, limit: bigint) => client.readContract({
        ...options, functionName: "getWalletJobIds", args: [wallet, offset, limit],
      }),
    };
  }
  if (status === "open") {
    return {
      count: () => client.readContract({ ...options, functionName: "openJobCount" }),
      list: (offset: bigint, limit: bigint) => client.readContract({
        ...options, functionName: "getOpenJobIds", args: [offset, limit],
      }),
    };
  }
  return {
    count: () => client.readContract({ ...options, functionName: "jobCount" }),
    list: (offset: bigint, limit: bigint) => client.readContract({
      ...options, functionName: "getJobIds", args: [offset, limit],
    }),
  };
}

function matches(job: EscrowJob, filters: ReturnType<typeof readFilters>, timestamp: bigint) {
  if (!isPublicJob(job, timestamp)) return false;
  if (filters.status !== "all" && JOB_STATUSES[job.status] !== filters.status) return false;
  if (filters.agentId !== null) {
    if (job.agreedAmount === BigInt(0) || job.agentId !== filters.agentId) return false;
    if (filters.wallet && !isAddressEqual(job.agent, filters.wallet)) return false;
  }
  const searchable = [job.title, job.description, ...job.skills].join(" ").normalize("NFKC").toLowerCase();
  return filters.terms.every((term) => searchable.includes(term));
}

// The browser already knows the page's IDs from the public escrow index. Check roles
// before it downloads any particular entry. Never return content or identifiers here.
export function POST(request: Request) {
  return jobApiResponse(request, async () => {
    const body = await readJobApiBody(request);
    const legacy = body.legacy === true;
    const wallet = body.wallet == null && !legacy ? null : jobApiWallet(body.wallet);
    if (!Array.isArray(body.ids) || !body.ids.length || body.ids.length > PAGE_SIZE) {
      jobApiError(400, "invalid_page", "Provide up to 12 job numbers.");
    }
    const ids = body.ids.map((value) => {
      const id = typeof value === "string" ? parseAgentId(value) : null;
      if (id === null || (!legacy && id === BigInt(0))) jobApiError(400, "invalid_job_id", "Invalid job number.");
      return id;
    });
    const { client, contract } = await getJobApiContext(request);
    const { number: blockNumber, timestamp } = await client.getBlock({ blockTag: "latest" });
    const allowed = await Promise.all(ids.map(async (id) => {
      if (legacy) {
        const job = await client.readContract({ address: legacyJobsAddress, abi: legacyJobsAbi,
          functionName: "getJob", args: [id], blockNumber });
        return Boolean(wallet && (isAddressEqual(wallet, job.poster) || isAddressEqual(wallet, job.acceptedBidder)));
      }
      const job = await client.readContract({ ...contract, functionName: "getJob", args: [id], blockNumber });
      return isJobBiddingOpen({ ...job, id }, timestamp)
        || Boolean(wallet && (isAddressEqual(wallet, job.poster) || isAddressEqual(wallet, job.agent)));
    }));
    return { blockNumber: blockNumber.toString(), allowed };
  });
}

export function GET(request: Request) {
  return jobApiResponse(request, async () => {
    const params = new URL(request.url).searchParams;
    const filters = readFilters(params);
    const context = await getJobApiContext(request);
    if (new URL(request.url).pathname.startsWith("/api/v2/")) {
      filters.filterKey = createHash("sha256").update(context.contract.address + filters.filterKey).digest("hex");
    }
    const cursor = readCursor(params.get("cursor"), filters.filterKey);
    const { client, contract } = context;
    // Pin index positions only. A stale or forged cursor must never replay an old brief.
    const { number: latest, timestamp } = await client.getBlock({ blockTag: "latest" });
    const blockNumber = cursor?.blockNumber ?? latest;
    if (blockNumber > latest) jobApiError(400, "invalid_cursor", "Use a cursor from a previous page.");
    const index = jobIndex(context, blockNumber, filters.wallet, filters.status);
    const count = await index.count();
    let offset = cursor?.offset ?? BigInt(0);
    let scanned = 0;
    const jobs = [];

    while (offset < count && scanned < SCAN_LIMIT && jobs.length < filters.limit) {
      const ids = await index.list(offset, BigInt(Math.min(PAGE_SIZE, SCAN_LIMIT - scanned)));
      if (ids.length === 0) throw new Error("The escrow returned an inconsistent job index.");
      const rows = await Promise.all(ids.map(async (id) => ({
        ...await client.readContract({ ...contract, functionName: "getJob", args: [id], blockNumber: latest }),
        id,
      })));
      for (const job of rows) {
        // Advance only past inspected jobs so a match beyond the limit stays on the next page.
        offset += ONE;
        scanned++;
        if (!matches(job, filters, timestamp)) continue;
        jobs.push(serializeJob(job, timestamp));
        if (jobs.length === filters.limit) break;
      }
    }

    return {
      ...jobApiMetadata(contract.address),
      jobs,
      nextCursor: offset < count
        ? Buffer.from(JSON.stringify([blockNumber.toString(), offset.toString(), filters.filterKey])).toString("base64url")
        : null,
    };
  });
}
