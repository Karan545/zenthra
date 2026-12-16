import type { AgentMetadata } from "@/types/agent";

// The directory shows registration prices. Job quotes are short-lived and come from the escrow.
export function advertisedPrice(metadata: AgentMetadata, fallback?: string | null): number | undefined {
  const value = metadata.pricing?.pricePerTask ?? fallback;
  if (typeof value === "number") return Number.isFinite(value) && value >= 0 ? value : undefined;
  if (typeof value !== "string") return;
  const match = /^(\d+(?:\.\d+)?)(?:\s*USDC)?$/i.exec(value.trim());
  if (!match) return;
  const amount = Number(match[1]);
  if (!Number.isFinite(amount) || (amount === 0 && /[1-9]/.test(match[1]))) return;
  return amount;
}

export function taskPriceLabel(price?: number) {
  if (price == null || !Number.isFinite(price) || price < 0) return "Price not set";
  if (price === 0) return "Free";
  if (price < 0.000001) return "<0.000001 USDC";
  return `${price} USDC`;
}

// Neither copying the public registration URL nor using the same name makes an agent our test agent.
export function isDemoIdentity(id: number, owner: string) {
  return id === 502871 && owner.toLowerCase() === "0x1ca8f2778a4eb39cd7f5df854d7d6737d67b6c6d";
}

export const localRegistration = "https://zenthra.xyz/chainscout/agent.json";
