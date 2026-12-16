import {
  formatUnits, getAddress, isAddress, isAddressEqual, keccak256, parseAbi, parseUnits, zeroAddress,
  type Address, type PublicClient,
} from "viem";
import { zenthraJobEscrowAbi } from "@/config/abis/zenthraJobEscrow";
import { arcMainnet } from "@/config/chains";
import { identityRegistryAddress, usdcAddress } from "@/config/contracts";
import type { ReadContractReturnType } from "viem";
import { ORIGINAL_JOB_ESCROW } from "@/config/productionDeployment";

const configuredAddress = process.env.NEXT_PUBLIC_ZENTHRA_JOB_ESCROW_ADDRESS?.trim();
export const jobEscrowAddress = configuredAddress && isAddress(configuredAddress, { strict: false })
  && configuredAddress.toLowerCase() !== zeroAddress
  ? getAddress(configuredAddress.toLowerCase())
  : undefined;
export const invalidEscrowAddress = Boolean(configuredAddress && !jobEscrowAddress);

const policyAddress = process.env.NEXT_PUBLIC_ZENTHRA_AUTOBID_ESCROW_ADDRESS?.trim();
const policyHash = process.env.NEXT_PUBLIC_ZENTHRA_AUTOBID_RUNTIME_HASH?.trim().toLowerCase();
export const policyEscrowAddress = policyAddress && isAddress(policyAddress)
  && policyHash && /^0x[0-9a-f]{64}$/.test(policyHash)
  && ![zeroAddress, ORIGINAL_JOB_ESCROW, "0xCa8e89F098be49a5514B30D7963854aB547062A9"].some(
    address => address.toLowerCase() === policyAddress.toLowerCase(),
  ) && policyAddress.toLowerCase() !== jobEscrowAddress?.toLowerCase()
  ? getAddress(policyAddress) : undefined;

const policyVersionAbi = parseAbi(["function AUTO_BID_VERSION() view returns (uint256)"]);

export const ESCROW_STATUS = {
  Open: 0,
  InProgress: 1,
  Submitted: 2,
  Completed: 3,
  Rejected: 4,
  Cancelled: 5,
} as const;

export const JOB_LIMITS = { title: 120, description: 2400, skillCount: 16, skill: 48, message: 600, deliverable: 1200, bids: 50 };
const MAX_UINT256 = (BigInt(1) << BigInt(256)) - BigInt(1);

export type EscrowJob = ReadContractReturnType<typeof zenthraJobEscrowAbi, "getJob"> & { id: bigint };
export type EscrowBid = ReadContractReturnType<typeof zenthraJobEscrowAbi, "getBids">[number];

export function parseJobId(value: string): bigint | null {
  const id = parseAgentId(value);
  return id ? id : null;
}

export function parseAgentId(value: string): bigint | null {
  if (!/^\d{1,78}$/.test(value)) return null;
  const id = BigInt(value);
  return id <= MAX_UINT256 ? id : null;
}

export function parseJobBudget(value: string): bigint | null {
  const normalized = value.trim();
  if (!/^(?:\d{1,78}(?:\.\d{0,6})?|\.\d{1,6})$/.test(normalized)) return null;
  const amount = parseUnits(normalized, 6);
  return amount > BigInt(0) && amount <= MAX_UINT256 ? amount : null;
}

export function formatJobBudget(amount: bigint): string {
  return formatUnits(amount, 6);
}

export function byteLength(value: string): number {
  return new TextEncoder().encode(value).length;
}

export function formatJobDate(timestamp: bigint): string {
  return new Date(Number(timestamp) * 1000).toLocaleString(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  });
}

export function isJobBiddingOpen(job: EscrowJob, timestamp = BigInt(Math.floor(Date.now() / 1000))): boolean {
  return job.status === ESCROW_STATUS.Open && (job.deadline === BigInt(0) || job.deadline > timestamp);
}

export async function checkJobEscrow(client: PublicClient, address: Address): Promise<boolean> {
  const [chainId, code] = await Promise.all([client.getChainId(), client.getCode({ address })]);
  if (chainId !== arcMainnet.id || !code || code === "0x") return false;
  if (policyEscrowAddress && isAddressEqual(address, policyEscrowAddress)) {
    if (keccak256(code) !== policyHash) return false;
    const version = await client.readContract({ address, abi: policyVersionAbi, functionName: "AUTO_BID_VERSION" });
    if (version !== BigInt(2)) return false;
  }
  const contract = { address, abi: zenthraJobEscrowAbi } as const;
  const [registry, token] = await Promise.all([
    client.readContract({ ...contract, functionName: "identityRegistry" }),
    client.readContract({ ...contract, functionName: "usdc" }),
    client.readContract({ ...contract, functionName: "openJobCount" }),
  ]);
  return isAddressEqual(registry, identityRegistryAddress) && isAddressEqual(token, usdcAddress);
}
