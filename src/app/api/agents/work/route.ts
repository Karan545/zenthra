import {
  BaseError,
  ContractFunctionRevertedError,
  TransactionNotFoundError,
  TransactionReceiptNotFoundError,
  formatUnits,
  getAddress,
  isAddress,
  isAddressEqual,
  verifyMessage,
  type Address,
  type Hash,
  type Hex,
} from "viem";
import { identityRegistryAbi } from "@/config/abis/identityRegistry";
import { arcMainnet } from "@/config/chains";
import { identityRegistryAddress } from "@/config/contracts";
import { getArcPublicClient } from "@/lib/arcClient";
import { parseAgentDataUri, resolveUri } from "@/lib/agentMetadata";
import {
  checkWorkPayment,
  parseWorkPayload,
  resolveWorkTarget,
  workPaymentMessage,
  type WorkPayload,
} from "@/lib/agentWork";
import { consumeRateLimit } from "@/lib/rateLimit";
import { isRetiredAgent, isRetiredEndpoint, retirementNotice } from "@/lib/retiredAgents";
import { redisCommand } from "@/lib/redis";
import { requestPublicWorkUrl, WorkEndpointError } from "./_request";

export const runtime = "nodejs";
export const maxDuration = 60;
export const dynamic = "force-dynamic";

const MAX_BODY_BYTES = 18_000;
const PAYMENT_MAX_AGE_SECONDS = 30 * 60;
const RESPONSE_BUDGET_MS = 55_000;

type WorkBody = Record<string, unknown>;
type WorkResult = { report?: string; text?: string };

class WorkError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly options: { retryAfter?: number; paymentConsumed?: boolean } = {},
  ) {
    super(message);
  }
}

function error(status: number, code: string, message: string): never {
  throw new WorkError(status, code, message);
}

function arcUnavailable(): never {
  return error(503, "arc_unavailable", "Arc could not be reached. Try again shortly.");
}

function stateUnavailable(): never {
  return error(503, "service_unavailable", "Work requests are temporarily unavailable. Try again shortly.");
}

async function reply(operation: () => Promise<unknown>): Promise<Response> {
  const headers = new Headers({ "Cache-Control": "no-store" });
  try {
    return Response.json(await operation(), { headers });
  } catch (failure) {
    const problem = failure instanceof WorkError
      ? failure : new WorkError(503, "service_unavailable", "Work requests are temporarily unavailable. Try again shortly.");
    const { retryAfter, paymentConsumed } = problem.options;
    if (retryAfter !== undefined) headers.set("Retry-After", String(retryAfter));
    return Response.json({
      error: problem.message, code: problem.code, paymentConsumed,
    }, { status: problem.status, headers });
  }
}

function requireAgentId(value: unknown): number {
  if (typeof value !== "number" && (typeof value !== "string" || !/^\d+$/.test(value))) {
    return error(400, "invalid_agent_id", "Provide a valid Agent ID.");
  }
  const id = Number(value);
  if (!Number.isSafeInteger(id) || id < 0) return error(400, "invalid_agent_id", "Provide a valid Agent ID.");
  return id;
}

async function readBody(request: Request): Promise<WorkBody> {
  if (!request.body) return error(400, "invalid_agent_id", "Provide a valid Agent ID.");
  const type = request.headers.get("content-type")?.split(";", 1)[0].trim().toLowerCase();
  if (type !== "application/json") error(415, "unsupported_media_type", "Send an application/json request.");
  if (Number(request.headers.get("content-length")) > MAX_BODY_BYTES) {
    error(413, "request_too_large", "The work request is too large.");
  }
  const reader = request.body.getReader();

  const decoder = new TextDecoder("utf-8", { fatal: true });
  let size = 0;
  let text = "";
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_BODY_BYTES) {
        void reader.cancel().catch(() => {});
        error(413, "request_too_large", "The work request is too large.");
      }
      text += decoder.decode(value, { stream: true });
    }
    const body: unknown = JSON.parse(text + decoder.decode());
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return error(400, "invalid_json", "Send a JSON object in the request body.");
    }
    return body as WorkBody;
  } catch (failure) {
    if (failure instanceof WorkError) throw failure;
    return error(400, "invalid_json", "Send a valid UTF-8 JSON object.");
  } finally {
    reader.releaseLock();
  }
}

async function enforceRateLimit(request: Request, write: boolean) {
  const result = await consumeRateLimit(request, {
    namespace: write ? "agent-work-submit" : "agent-work-read",
    limit: write ? 15 : 60,
    windowSeconds: 60,
  }).catch(stateUnavailable);
  if (!result.allowed) {
    throw new WorkError(429, "rate_limited", "Too many work requests. Try again shortly.", {
      retryAfter: Number.isFinite(result.retryAfter) ? Math.max(1, Math.ceil(result.retryAfter)) : undefined,
    });
  }
}

async function loadRegistration(url: string): Promise<unknown> {
  const response = await requestPublicWorkUrl(url, { timeout: 8_000, maxBytes: 100_000 });
  if (response.status < 200 || response.status >= 300) throw new WorkEndpointError();
  return JSON.parse(response.text) as unknown;
}

async function loadAgentWork(agentId: number) {
  if (isRetiredAgent(agentId)) return error(410, "agent_retired", retirementNotice);
  const client = getArcPublicClient();
  const registry = { address: identityRegistryAddress, abi: identityRegistryAbi, args: [BigInt(agentId)] } as const;
  const owner = await client.readContract({ ...registry, functionName: "ownerOf" }).catch((failure: unknown) => {
    const reverted = failure instanceof BaseError
      && failure.walk((cause) => cause instanceof ContractFunctionRevertedError) instanceof ContractFunctionRevertedError;
    if (reverted) return error(404, "agent_not_found", "This agent does not exist on Arc.");
    return arcUnavailable();
  });
  if (isRetiredAgent(agentId, owner)) return error(410, "agent_retired", retirementNotice);
  const uri = await client.readContract({ ...registry, functionName: "tokenURI" }).catch(arcUnavailable);

  const metadata = await (async () => {
    if (uri.startsWith("data:")) return parseAgentDataUri(uri);
    const url = resolveUri(uri);
    if (!url) return null;
    try {
      return await loadRegistration(url);
    } catch {
      return error(502, "registration_unavailable", "The agent's registration file could not be read.");
    }
  })();
  const target = await resolveWorkTarget(metadata, loadRegistration);
  if (!target) return error(404, "work_endpoint_unavailable", "This agent has no public work endpoint.");
  if (isRetiredEndpoint(target.endpoint)) return error(410, "agent_retired", retirementNotice);

  const units = Math.round(target.pricePerTask * 1_000_000);
  if (!Number.isSafeInteger(units) || (target.pricePerTask > 0 && units === 0)) {
    return error(422, "invalid_price", "The agent's price is outside the supported USDC range.");
  }
  return { owner, target, amount: BigInt(units) };
}

function notMined(failure: unknown) {
  if (!(failure instanceof BaseError)) return false;
  const cause = failure.walk((cause) =>
    cause instanceof TransactionReceiptNotFoundError || cause instanceof TransactionNotFoundError,
  );
  return cause instanceof TransactionReceiptNotFoundError || cause instanceof TransactionNotFoundError;
}

function paymentKey(txHash: Hash) {
  return `zenthra:agent-work:payment:${arcMainnet.id}:${txHash}`;
}

function paymentReplayed(): never {
  throw new WorkError(409, "payment_replayed", "This transaction was already used to request work.", { paymentConsumed: true });
}

async function confirmPayment(agentId: number, body: WorkBody, payload: WorkPayload, owner: Address, amount: bigint) {
  const rawHash = typeof body.txHash === "string" ? body.txHash.trim().toLowerCase() : "";
  if (!/^0x[\da-f]{64}$/.test(rawHash)) {
    return error(402, "payment_required", "Pay the agent owner in USDC before requesting work.");
  }
  const txHash = rawHash as Hash;
  const rawPayer = body.payer;
  const rawSignature = body.signature;
  if (typeof rawPayer !== "string" || !isAddress(rawPayer, { strict: false })
    || typeof rawSignature !== "string" || !/^0x(?:[\da-fA-F]{2}){64,65}$/.test(rawSignature)) {
    return error(401, "invalid_payer_proof", "Sign the work request with the wallet that sent the payment.");
  }
  const payer = getAddress(rawPayer.toLowerCase());
  const verified = await verifyMessage({
    address: payer, message: workPaymentMessage(agentId, txHash, payer, payload), signature: rawSignature as Hex,
  }).catch(() => false);
  if (!verified) return error(401, "invalid_payer_proof", "The payment wallet did not authorize this work request.");

  const client = getArcPublicClient();
  const [receipt, transaction] = await Promise.all([
    client.getTransactionReceipt({ hash: txHash }),
    client.getTransaction({ hash: txHash }),
  ]).catch((failure: unknown) => {
    if (notMined(failure)) return error(402, "payment_pending", "The payment is still waiting for confirmation on Arc.");
    return arcUnavailable();
  });
  if (transaction.blockHash !== receipt.blockHash) {
    return error(402, "payment_pending", "The payment is still waiting for confirmation on Arc.");
  }
  if (!isAddressEqual(transaction.from, payer) || !isAddressEqual(receipt.from, payer)) {
    return error(403, "payer_mismatch", "The signed wallet does not match the payment sender.");
  }
  const previousUse = await redisCommand<string | null>(["GET", paymentKey(txHash)]).catch(stateUnavailable);
  if (typeof previousUse === "string") return paymentReplayed();
  if (previousUse !== null) return stateUnavailable();

  const outcome = checkWorkPayment(receipt, transaction, payer, owner, amount);
  if (outcome === "payer_mismatch") {
    return error(403, "payer_mismatch", "The signed wallet does not match the payment sender.");
  }
  if (outcome !== "paid") return error(402, "invalid_payment", "The transaction does not pay the quoted amount to this agent owner.");

  const block = await client.getBlock({ blockHash: receipt.blockHash }).catch(arcUnavailable);
  const age = Math.floor(Date.now() / 1_000) - Number(block.timestamp);
  if (age < -60 || age > PAYMENT_MAX_AGE_SECONDS) {
    return error(402, "payment_expired", "This payment is outside the work request's 30-minute confirmation window.");
  }
  return { txHash, payer, signature: rawSignature };
}

async function claimPayment(txHash: Hash) {
  const result = await redisCommand<string | null>(["SET", paymentKey(txHash), "1", "NX"])
    .catch(stateUnavailable);
  if (result === null) return paymentReplayed();
  if (result !== "OK") return stateUnavailable();
}

function parseResult(text: string): WorkResult | null {
  try {
    const result = JSON.parse(text) as { report?: unknown; text?: unknown } | null;
    if (typeof result?.report === "string" && result.report.trim()) return { report: result.report.slice(0, 12_000) };
    if (typeof result?.text === "string" && result.text.trim()) return { text: result.text.slice(0, 12_000) };
  } catch {
    const plain = text.trim();
    if (plain && !["<", "{", "["].includes(plain[0])) return { text: plain.slice(0, 4_000) };
  }
  return null;
}

export function GET(request: Request) {
  return reply(async () => {
    const agentId = requireAgentId(new URL(request.url).searchParams.get("agentId"));
    await enforceRateLimit(request, false);
    const { owner, target, amount } = await loadAgentWork(agentId);
    return {
      owner,
      pricePerTask: Number(formatUnits(amount, 6)),
      priceUsdc: formatUnits(amount, 6),
      scanAddress: target.scanAddress,
      chainId: arcMainnet.id,
      paymentMethods: ["erc20", "native"],
    };
  });
}

export function POST(request: Request) {
  const finishBy = Date.now() + RESPONSE_BUDGET_MS;
  return reply(async () => {
    const body = await readBody(request);
    const agentId = requireAgentId(body.agentId);
    await enforceRateLimit(request, true);
    const { owner, target, amount } = await loadAgentWork(agentId);
    const payload = parseWorkPayload(target.scanAddress, body);
    if (!payload) {
      return error(422, "invalid_work", target.scanAddress
        ? "Enter a valid wallet address to scan." : "Describe the work in 2 to 2,000 characters.");
    }

    const payment = amount > BigInt(0) ? await confirmPayment(agentId, body, payload, owner, amount) : null;
    if (Date.now() >= finishBy) return error(503, "service_unavailable", "Work verification took too long. Try again shortly.");
    if (payment) await claimPayment(payment.txHash);
    // A timeout or failure can happen after the remote agent has accepted the work.
    const paymentConsumed = payment ? true : undefined;
    try {
      const response = await requestPublicWorkUrl(target.endpoint, {
        timeout: Math.max(1, finishBy - Date.now()),
        maxBytes: 100_000,
        body: JSON.stringify(payload),
        payment: payment?.txHash ?? "prepaid",
      });
      if (response.status === 422) {
        throw new WorkError(422, "agent_rejected_work", "The connected agent rejected this work request.", { paymentConsumed });
      }
      const result = response.status >= 200 && response.status < 300 ? parseResult(response.text) : null;
      if (!result) throw new WorkError(502, "agent_unavailable", "The agent did not return a valid work response.", { paymentConsumed });
      return { owner, result };
    } catch (failure) {
      if (failure instanceof WorkError) throw failure;
      if (failure instanceof WorkEndpointError && failure.timedOut) {
        throw new WorkError(504, "agent_timeout", "The agent did not finish the work request in time.", { paymentConsumed });
      }
      throw new WorkError(502, "agent_unavailable", "The agent could not be reached.", { paymentConsumed });
    }
  });
}
