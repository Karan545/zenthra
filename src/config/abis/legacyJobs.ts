import { getAddress, parseAbi, type ReadContractReturnType } from "viem";

export const legacyJobsAddress = getAddress("0xca8e89f098be49a5514b30d7963854ab547062a9");

export const legacyJobsAbi = parseAbi([
  "struct Job { uint256 id; address poster; string description; uint256 budget; uint8 status; address acceptedBidder; string deliverable; uint256 createdAt; uint256 acceptedAt; }",
  "struct Bid { address bidder; uint256 amount; string message; uint256 timestamp; }",
  "function getJob(uint256 jobId) view returns (Job)",
  "function getBids(uint256 jobId) view returns (Bid[])",
  "function jobCount() view returns (uint256)",
  "function INPROGRESS_TIMEOUT() view returns (uint256)",
  "function usdc() view returns (address)",
  "function acceptBid(uint256 jobId, uint256 bidIndex)",
  "function cancelJob(uint256 jobId)",
  "function submitWork(uint256 jobId, string deliverable)",
  "function approve(uint256 jobId)",
  "function reject(uint256 jobId)",
]);

export type LegacyJob = ReadContractReturnType<typeof legacyJobsAbi, "getJob">;
export type LegacyBid = ReadContractReturnType<typeof legacyJobsAbi, "getBids">[number];
