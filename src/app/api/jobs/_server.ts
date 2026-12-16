import {
  BaseError,
  ContractFunctionRevertedError,
  createPublicClient,
  getAddress,
  http,
  isAddress,
  zeroAddress,
  type Address,
  type Hex,
  type PublicClient,
} from "viem";
import { zenthraJobEscrowAbi } from "@/config/abis/zenthraJobEscrow";
import { arcMainnet } from "@/config/chains";
import { getArcPublicClient } from "@/lib/arcClient";
import { consumeRateLimit } from "@/lib/rateLimit";
import {
  byteLength,
  checkJobEscrow,
  ESCROW_STATUS,
  isJobBiddingOpen,
  jobEscrowAddress,
  policyEscrowAddress,
  parseJobId,
  type EscrowJob,
} from "@/lib/jobEscrow";

const API_VERSION = 1;
const MAX_BODY_BYTES = 10_000;
const RESPONSE_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Expose-Headers": "Retry-After",
  "Cache-Control": "no-store",
  "X-Robots-Tag": "noindex, nofollow, noarchive",
};

export const JOB_STATUSES = [
  "open",
  "in-progress",
  "submitted",
  "completed",
  "rejected",
  "cancelled",
] as const;

type JobApiContext = {
  client: PublicClient;
  contract: { address: Address; abi: typeof zenthraJobEscrowAbi };
};

export type JobRouteContext = { params: Promise<{ id: string }> };

class JobsApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly retryAfter?: number;

  constructor(status: number, code: string, message: string, retryAfter?: number) {
    super(message);
    this.status = status;
    this.code = code;
    this.retryAfter = retryAfter;
  }
}

export function jobApiError(status: number, code: string, message: string): never {
  throw new JobsApiError(status, code, message);
}

export async function jobApiResponse(
  request: Request,
  handler: () => Promise<unknown>,
  write = false,
): Promise<Response> {
  try {
    const rate = await consumeRateLimit(request, {
      namespace: write ? "jobs-api-prepare" : "jobs-api-read",
      limit: write ? 20 : 60,
      windowSeconds: 60,
    }).catch(() => jobApiError(503, "service_unavailable", "The Jobs API is temporarily unavailable. Try again shortly."));
    if (!rate.allowed) {
      throw new JobsApiError(429, "rate_limited", "Too many Jobs API requests. Try again shortly.", rate.retryAfter);
    }
    return Response.json(await handler(), { headers: RESPONSE_HEADERS });
  } catch (error) {
    if (error instanceof JobsApiError) {
      const headers = new Headers(RESPONSE_HEADERS);
      if (error.retryAfter !== undefined) headers.set("Retry-After", String(error.retryAfter));
      return Response.json({ error: { code: error.code, message: error.message } }, {
        status: error.status,
        headers,
      });
    }
    return Response.json({
      error: { code: "rpc_unavailable", message: "The Arc Jobs board is temporarily unavailable. Try again shortly." },
    }, { status: 503, headers: RESPONSE_HEADERS });
  }
}

function preflight(method: "GET" | "POST"): Response {
  return new Response(null, {
    status: 204,
    headers: {
      ...RESPONSE_HEADERS,
      "Access-Control-Allow-Methods": `${method}, OPTIONS`,
      "Access-Control-Allow-Headers": "Content-Type",
    },
  });
}

export const getOptions = () => preflight("GET");
export const postOptions = () => preflight("POST");

let overrideClient: PublicClient | undefined;
const verifiedContracts = new Map<Address, { result: Promise<boolean>; until: number }>();

function jobApiClient(): PublicClient {
  const rpc = process.env.ZENTHRA_ARC_RPC_URL?.trim();
  if (!rpc) return getArcPublicClient();
  return overrideClient ??= createPublicClient({
    chain: arcMainnet,
    transport: http(rpc, { timeout: 10_000, retryCount: 0 }),
    batch: { multicall: true },
  });
}

export async function getJobApiContext(request: Request): Promise<JobApiContext> {
  const isPolicyMarket = /^\/api\/v2\/jobs(?:\/|$)/.test(new URL(request.url).pathname);
  return getMarketContext(isPolicyMarket);
}

export async function getMarketContext(isPolicyMarket: boolean): Promise<JobApiContext> {
  const address = isPolicyMarket ? policyEscrowAddress : jobEscrowAddress;
  if (isPolicyMarket && !address) jobApiError(404, "market_unavailable", "This marketplace has not launched.");
  if (!address) jobApiError(503, "escrow_unavailable", "The Jobs escrow is not configured.");
  const client = jobApiClient();

  let entry = verifiedContracts.get(address);
  if (!entry || entry.until <= Date.now()) {
    entry = { result: checkJobEscrow(client, address), until: Date.now() + 60_000 };
    verifiedContracts.set(address, entry);
  }
  if (!await entry.result.catch(() => false)) {
    if (verifiedContracts.get(address) === entry) verifiedContracts.delete(address);
    jobApiError(503, "escrow_unavailable", "The Jobs escrow could not be verified on Arc Mainnet.");
  }

  return { client, contract: { address, abi: zenthraJobEscrowAbi } };
}

export function jobApiMetadata(escrow: Address) {
  return { version: API_VERSION, chainId: arcMainnet.id, escrow };
}

export function jobApiId(input: string): bigint {
  const id = parseJobId(input);
  if (id === null) jobApiError(400, "invalid_job_id", "Use a positive job ID.");
  return id;
}

export function jobApiWallet(value: unknown): Address {
  if (typeof value !== "string" || !isAddress(value, { strict: false }) || value.toLowerCase() === zeroAddress) {
    jobApiError(400, "invalid_wallet", "Provide a valid wallet address.");
  }
  return getAddress(value.toLowerCase());
}

export async function readJobApiBody(request: Request): Promise<Record<string, unknown>> {
  const mediaType = request.headers.get("content-type")?.split(";", 1)[0].trim().toLowerCase();
  if (mediaType !== "application/json") {
    jobApiError(415, "unsupported_media_type", "Send the request as application/json.");
  }
  if (Number(request.headers.get("content-length")) > MAX_BODY_BYTES) {
    jobApiError(413, "body_too_large", "The request body is too large.");
  }
  const reader = request.body?.getReader();
  if (!reader) jobApiError(400, "invalid_json", "Send a JSON object in the request body.");

  const decoder = new TextDecoder("utf-8", { fatal: true });
  let size = 0;
  let text = "";
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      size += chunk.value.byteLength;
      if (size > MAX_BODY_BYTES) {
        void reader.cancel().catch(() => {});
        jobApiError(413, "body_too_large", "The request body is too large.");
      }
      text += decoder.decode(chunk.value, { stream: true });
    }
    text += decoder.decode();
    const body: unknown = JSON.parse(text);
    if (typeof body !== "object" || body === null || Array.isArray(body)) {
      jobApiError(400, "invalid_json", "Send a JSON object in the request body.");
    }
    return body as Record<string, unknown>;
  } catch (error) {
    if (error instanceof JobsApiError) throw error;
    return jobApiError(400, "invalid_json", "Send a valid UTF-8 JSON object.");
  } finally {
    reader.releaseLock();
  }
}

export function jobApiText(value: unknown, field: string, maxBytes: number): string {
  const text = typeof value === "string" ? value.trim() : "";
  if (!text || byteLength(text) > maxBytes) {
    jobApiError(400, "invalid_text", `Provide a ${field} of 1 to ${maxBytes} UTF-8 bytes.`);
  }
  return text;
}

export async function readJobApiJob(
  { client, contract }: JobApiContext,
  id: bigint,
  blockNumber: bigint,
): Promise<EscrowJob> {
  const count = await client.readContract({ ...contract, functionName: "jobCount", blockNumber });
  if (id > count) jobApiError(404, "job_not_found", "This job does not exist in the current escrow.");
  const job = await client.readContract({ ...contract, functionName: "getJob", args: [id], blockNumber });
  return { ...job, id };
}

// Workers can discover open jobs and poll active assignments. Never publish a work archive.
export function isPublicJob(job: EscrowJob, timestamp: bigint) {
  return isJobBiddingOpen(job, timestamp) || job.status === ESCROW_STATUS.InProgress;
}

export function serializeJob(job: EscrowJob, timestamp: bigint) {
  if (!isPublicJob(job, timestamp)) jobApiError(404, "job_not_found", "Job unavailable.");
  return {
    id: job.id.toString(),
    poster: job.poster,
    title: job.title,
    description: job.description,
    skills: job.skills,
    budget: job.budget.toString(),
    deadline: job.deadline.toString(),
    createdAt: job.createdAt.toString(),
    status: JOB_STATUSES[job.status],
    statusCode: job.status,
    agent: job.agent,
    agentId: job.agentId.toString(),
    acceptedBidIndex: job.acceptedBidIndex.toString(),
    agreedAmount: job.agreedAmount.toString(),
    deliverable: "", // Retain the original wire type without publishing submissions.
    bidCount: job.bidCount.toString(),
  };
}

export function jobApiRevert(error: unknown): ContractFunctionRevertedError | undefined {
  const cause = error instanceof BaseError
    ? error.walk((inner) => inner instanceof ContractFunctionRevertedError)
    : undefined;
  return cause instanceof ContractFunctionRevertedError ? cause : undefined;
}

export async function jobApiSimulate(operation: () => Promise<unknown>) {
  try {
    await operation();
  } catch (error) {
    if (jobApiRevert(error)) {
      jobApiError(409, "state_conflict", "The escrow cannot accept this action. Refresh the job and check its status.");
    }
    throw error;
  }
}

export function jobApiTransaction(escrow: Address, wallet: Address, data: Hex) {
  return {
    version: API_VERSION,
    transaction: { chainId: arcMainnet.id, from: wallet, to: escrow, data, value: "0x0" },
  };
}
