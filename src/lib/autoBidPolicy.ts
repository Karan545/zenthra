import { getAddress, isAddress, isAddressEqual, parseAbi, parseUnits, zeroAddress } from "viem";
import { policyEscrowAddress } from "@/lib/jobEscrow";

export const autoBidPolicyAbi = parseAbi([
  "struct Terms { address relayer; string skill; uint256 quote; uint256 feePerBid; uint256 dailyFeeCap; uint32 dailyBidCap; uint64 validUntil; }",
  "function AUTO_BID_VERSION() view returns (uint256)",
  "function autoBidRevision(uint256 jobId,uint256 bidIndex) view returns (uint256)",
  "function autoBidPolicies(uint256 agentId) view returns (address owner, uint256 revision, Terms terms)",
  "function autoBidCredits(uint256 agentId, address owner) view returns (uint256)",
  "function autoBidUsage(uint256 agentId, address owner) view returns (uint64 day,uint32 bids,uint256 fees)",
  "function setAutoBidPolicy(uint256 agentId, Terms terms) payable",
  "function depositAutoBidCredit(uint256 agentId) payable",
  "function revokeAutoBidPolicy(uint256 agentId)",
  "function withdrawAutoBidCredit(uint256 agentId, uint256 amount)",
]);

export function nativeAmount(text: string) {
  if (!/^\d{1,59}(?:\.\d{1,18})?$/.test(text.trim())) throw new Error("Enter a valid USDC amount.");
  const amount = parseUnits(text.trim(), 18);
  if (amount >= BigInt(2) ** BigInt(256)) throw new Error("USDC amount is too large.");
  return amount;
}

function readServiceTerms() {
  const relay = process.env.NEXT_PUBLIC_ZENTHRA_AUTOBID_RELAYER;
  const fee = process.env.NEXT_PUBLIC_ZENTHRA_AUTOBID_FEE_USDC;
  if (!policyEscrowAddress || !relay || !isAddress(relay)
    || isAddressEqual(relay, zeroAddress) || !fee) return null;
  try {
    return { board: policyEscrowAddress, relay: getAddress(relay), fee: nativeAmount(fee) };
  } catch {
    return null;
  }
}

export const autoBidService = readServiceTerms();
