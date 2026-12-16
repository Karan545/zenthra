import { decodeEventLog, isAddress, isAddressEqual, keccak256, stringToHex, type Address, type Hash, type Transaction, type TransactionReceipt } from "viem";
import { erc20Abi } from "@/config/abis/erc20";
import { arcMainnet } from "@/config/chains";
import { usdcAddress } from "@/config/contracts";

export type AgentWorkTarget = {
  endpoint: string;
  pricePerTask: number;
  scanAddress: boolean;
};

type RegistrationJson = {
  services?: Array<{ name?: string; endpoint?: string }>;
  pricing?: { pricePerTask?: number };
  x402Endpoint?: string;
  zenthraWorkInput?: "message" | "address";
};

/** Pull the paid work endpoint and price from an ERC-8004 registration file. */
export function workTargetFromRegistration(raw: unknown): AgentWorkTarget | null {
  if (!raw || typeof raw !== "object") return null;
  const file = raw as RegistrationJson;
  const services = Array.isArray(file.services) ? file.services : [];
  const endpointText = (value: unknown) => typeof value === "string" ? value.trim() : "";
  const named = (name: string) =>
    endpointText(services.find((service) => service?.name === name)?.endpoint);
  const endpoint = named("x402") || named("web") || endpointText(file.x402Endpoint);
  if (!endpoint.startsWith("https://")) return null;

  const advertisedPrice = file.pricing?.pricePerTask;
  const price = typeof advertisedPrice === "number" || typeof advertisedPrice === "string" ? Number(advertisedPrice) : 0;
  if (!URL.canParse(endpoint)) return null;
  if (file.zenthraWorkInput !== undefined && !["message", "address"].includes(file.zenthraWorkInput)) return null;

  return {
    endpoint,
    pricePerTask: Number.isFinite(price) && price > 0 ? price : 0,
    scanAddress: file.zenthraWorkInput === "address",
  };
}

/** Registration cards end in .json. The callable API is inside that file. */
export function looksLikeRegistrationUrl(value: string): boolean {
  try {
    return new URL(value).pathname.toLowerCase().endsWith(".json");
  } catch {
    return false;
  }
}

/**
 * Work target for a registration file.
 * When the listed endpoint is itself a registration card, follow it once
 * and keep the listed price.
 */
export async function resolveWorkTarget(
  raw: unknown,
  loadRegistration: (url: string) => Promise<unknown>
): Promise<AgentWorkTarget | null> {
  const outer = workTargetFromRegistration(raw);
  if (!outer || !isPublicHttpsUrl(outer.endpoint)) return null;
  if (!looksLikeRegistrationUrl(outer.endpoint)) return outer;

  let nested: unknown;
  try {
    nested = await loadRegistration(outer.endpoint);
  } catch {
    return null;
  }
  const inner = workTargetFromRegistration(nested);
  if (!inner || !isPublicHttpsUrl(inner.endpoint)) return null;
  if (inner.endpoint === outer.endpoint) return null;
  if (looksLikeRegistrationUrl(inner.endpoint)) return null;

  return {
    endpoint: inner.endpoint,
    pricePerTask: outer.pricePerTask > 0 ? outer.pricePerTask : inner.pricePerTask,
    scanAddress: inner.scanAddress,
  };
}

export function isPublicHttpsUrl(value: string): boolean {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.protocol !== "https:") return false;
  if (url.username || url.password) return false;
  const host = url.hostname.toLowerCase();
  if (
    host === "localhost" ||
    host.endsWith(".local") ||
    host.endsWith(".internal") ||
    host === "metadata.google.internal" ||
    host === "::1" ||
    host === "::"
  ) {
    return false;
  }
  if (host.includes(":")) {
    const head = host.split(":")[0] ?? "";
    if (head.startsWith("fc") || head.startsWith("fd") || head.startsWith("fe80")) {
      return false;
    }
  }
  if (
    /^(127\.|10\.|192\.168\.|169\.254\.|0\.|172\.(1[6-9]|2\d|3[0-1])\.)/.test(host)
  ) {
    return false;
  }
  return true;
}

export type WorkPayload = { address: string } | { message: string };

export function parseWorkPayload(scanAddress: boolean, body: { address?: unknown; message?: unknown }): WorkPayload | null {
  if (scanAddress) {
    const address = typeof body.address === "string" ? body.address.trim().toLowerCase() : "";
    return isAddress(address) ? { address } : null;
  }
  const message = typeof body.message === "string" ? body.message.trim() : "";
  return message.length >= 2 && message.length <= 2_000 ? { message } : null;
}

export function workPaymentMessage(agentId: number, txHash: Hash, payer: Address, payload: WorkPayload): string {
  const request = "address" in payload ? ["address", payload.address] : ["message", payload.message];
  const workHash = keccak256(stringToHex(JSON.stringify(request)));
  return [
    "Zenthra work authorization v1 (zenthra.xyz)",
    `Chain ID: ${arcMainnet.id}`,
    `Agent ID: ${agentId}`,
    `Payment transaction: ${txHash.toLowerCase()}`,
    `Payer: ${payer.toLowerCase()}`,
    `Work hash: ${workHash}`,
  ].join("\n");
}

/** Check a direct native payment or an official Arc USDC Transfer from the payer. */
export function checkWorkPayment(
  receipt: TransactionReceipt,
  transaction: Pick<Transaction, "from" | "to" | "value">,
  payer: Address,
  owner: Address,
  amount: bigint,
): "paid" | "payer_mismatch" | "invalid" {
  if (!isAddressEqual(receipt.from, payer) || !isAddressEqual(transaction.from, payer)) return "payer_mismatch";
  if (receipt.status !== "success") return "invalid";
  if (transaction.to && isAddressEqual(transaction.to, owner)
    && transaction.value >= amount * BigInt(1_000_000_000_000)) return "paid";

  let someoneElsePaid = false;
  for (const log of receipt.logs) {
    if (!isAddressEqual(log.address, usdcAddress)) continue;
    try {
      const decoded = decodeEventLog({
        abi: erc20Abi,
        data: log.data,
        topics: log.topics,
      });
      if (decoded.eventName !== "Transfer") continue;
      const { from, to, value } = decoded.args;
      if (!isAddressEqual(to, owner) || value < amount) continue;
      if (isAddressEqual(from, payer)) return "paid";
      someoneElsePaid = true;
    } catch {
      continue;
    }
  }
  return someoneElsePaid ? "payer_mismatch" : "invalid";
}
