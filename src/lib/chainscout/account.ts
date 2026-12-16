import { getAddress, isAddress, isAddressEqual, keccak256, parseAbi, zeroAddress, type Address, type PublicClient } from "viem";
import build from "./account-build.json" with { type: "json" };

export const chainScoutBoard = "0xD31F06816d872A15D1B8DbaFBA7031E4D6220F2B" as const;
export const chainScoutAccountAbi = parseAbi([
  "constructor(address reportSigner)",
  "function agentId() view returns (uint256)",
  "function controller() view returns (address)",
  "function reporter() view returns (address)",
  "function setReporter(address next)",
  "function execute(address target,uint256 value,bytes data) payable returns (bytes)",
  "function submitReport(uint256 jobId,string report)",
  "function collectEarnings()",
  "event Registered(uint256 indexed agentId,address indexed controller,address indexed reporter)",
]);

export function publicAddress(value: string | null | undefined): Address | null {
  return value && isAddress(value) && !isAddressEqual(value, zeroAddress) ? getAddress(value) : null;
}

export async function readChainScoutAccount(client: PublicClient, account: Address, blockNumber?: bigint) {
  const code = await client.getCode({ address: account, blockNumber });
  if (!code || keccak256(code) !== build.runtimeHash) return null;
  const options = { address: account, abi: chainScoutAccountAbi, blockNumber } as const;
  const [agentId, controller, reporter] = await Promise.all([
    client.readContract({ ...options, functionName: "agentId" }),
    client.readContract({ ...options, functionName: "controller" }),
    client.readContract({ ...options, functionName: "reporter" }),
  ]);
  return { account, agentId, controller, reporter };
}
