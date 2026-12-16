import { parseUnits } from "viem";

// Use the same UTC accounting and exact skill comparison as the V2 escrow.
type Terms = {
  relayer: string;
  skill: string;
  quote: bigint;
  feePerBid: bigint;
  dailyFeeCap: bigint;
  dailyBidCap: number;
  validUntil: bigint;
};

export function bidPolicyState(
  terms: Terms, credit: bigint, usage: readonly [bigint, number, bigint],
  service: { relay: string; fee: bigint }, now: bigint,
) {
  if (terms.validUntil <= now) return "expired";
  if (terms.relayer.toLowerCase() !== service.relay.toLowerCase() || terms.feePerBid !== service.fee) return "changed";
  if (!usableSkill(terms.skill)) return "skill";
  if (credit < terms.feePerBid) return "credit";
  if (usage[0] === now / BigInt(86400) &&
      (usage[1] >= terms.dailyBidCap || usage[2] + terms.feePerBid > terms.dailyFeeCap)) return "limit";
  return "ready";
}

export function usableSkill(skill: string) {
  return Boolean(skill && skill === skill.trim() && !/[,\r\n]/.test(skill) && new TextEncoder().encode(skill).length <= 48);
}

export function jobSkills(input: string) {
  return [...new Set(input.split(",").map(s => s.trim()).filter(Boolean))];
}

export type BidOffer = {
  agentId: string;
  owner: string;
  skill: string;
  quoteUsdc: string;
  validUntil: string;
  requiresAddress: boolean;
  testAgent: boolean;
};

export type BidPreview = {
  offers: BidOffer[];
  relay: string;
  checkedAt: number;
  incomplete: boolean;
  nextPage: number | null;
};

export function availableOffers(preview: BidPreview, poster: string, now: number) {
  if (preview.relay.toLowerCase() === poster.toLowerCase() || now - preview.checkedAt > 60) return [];
  return preview.offers.filter(offer =>
    offer.owner.toLowerCase() !== poster.toLowerCase() && Number(offer.validUntil) > now);
}

// This check runs in the browser. Never send a work-in-progress brief to the matcher.
export function singleWalletAddress(title: string, description: string) {
  const addresses = new Set((title + "\n" + description).toLowerCase().match(/\b0x[0-9a-f]{40}\b/g));
  const [address] = addresses;
  return addresses.size === 1 && !/^0x0{40}$/.test(address) ? address : null;
}

export function matchOffers(offers: BidOffer[], skills: string[], budget: bigint | null, title: string, description: string) {
  const tagged = offers.filter(offer => skills.includes(offer.skill));
  const address = singleWalletAddress(title, description);
  const qualified = tagged.filter(offer => !offer.requiresAddress || address);
  const toUnits = (offer: BidOffer) => parseUnits(offer.quoteUsdc, 6);
  const cheapest = qualified.reduce<BidOffer | undefined>((best, offer) =>
    !best || toUnits(offer) < toUnits(best) ? offer : best, undefined);
  const matches = qualified.filter(offer => budget !== null && toUnits(offer) <= budget);
  return { matches, missingAddress: tagged.length > qualified.length, minimum: cheapest?.quoteUsdc };
}
