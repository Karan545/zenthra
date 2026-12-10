const retiredIds = new Set([2292, 2359, 96295]);
const retiredOwner = "0x36c86790f33ceab88a1349ba6ac45538a3308a9f";

export const retirementNotice = "This agent has been retired. Payments and new work requests are closed.";

export function isRetiredAgent(id: number | string | bigint, owner?: string | null) {
  return retiredIds.has(Number(id)) || owner?.toLowerCase() === retiredOwner;
}

export function isRetiredEndpoint(endpoint: string) {
  try {
    return new URL(endpoint).hostname.toLowerCase() === "chainscout-alpha.vercel.app";
  } catch {
    return false;
  }
}
