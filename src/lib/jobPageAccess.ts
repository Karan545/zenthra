import type { Address } from "viem";

export async function checkJobPage(
  version: "original" | "policy" | "legacy", ids: readonly bigint[], wallet: Address | undefined, signal: AbortSignal,
) {
  const response = await fetch(version === "policy" ? "/api/v2/jobs" : "/api/jobs", {
    method: "POST", cache: "no-store", signal,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ids: ids.map(String), wallet, legacy: version === "legacy" }),
  });
  if (!response.ok) throw new Error("Could not check job visibility.");
  const { blockNumber, allowed } = await response.json();
  if (typeof blockNumber !== "string" || !/^\d+$/.test(blockNumber)
    || !Array.isArray(allowed) || allowed.length !== ids.length || allowed.some(flag => typeof flag !== "boolean")) {
    throw new Error("Invalid job visibility response.");
  }
  return { blockNumber: BigInt(blockNumber), ids: ids.filter((_, index) => allowed[index] === true) };
}
