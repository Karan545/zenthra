import { existsSync, readFileSync } from "node:fs";
import { createPublicClient, encodeDeployData, formatEther, getAddress, http, keccak256 } from "viem";
import { arcMainnet } from "../src/config/chains.ts";

export const releaseHash = "0x088baaa5eddd0a750c28557a05e5da3e472512f2484d429726e90e9ec2d6a308";
export const contractsOutput = existsSync(new URL("../contracts/foundry.toml", import.meta.url))
  ? new URL("../contracts/out/", import.meta.url)
  : new URL("../../contracts/out/", import.meta.url);
export function policyCreationData() {
  const file = new URL("ZenthraJobEscrowV2.sol/ZenthraJobEscrowV2.json", contractsOutput);
  const artifact = JSON.parse(readFileSync(file, "utf8"));
  return encodeDeployData({ abi: artifact.abi, bytecode: artifact.bytecode.object, args: [
    "0x8004A169FB4a3325136EB29fA0ceB6D2e539a432", "0x3600000000000000000000000000000000000000",
  ] });
}

export function releaseClient() {
  return createPublicClient({ chain: arcMainnet, transport: http(process.env.ZENTHRA_ARC_RPC_URL || undefined, { timeout: 12_000, retryCount: 1 }) });
}

export async function deploymentQuote(client, account) {
  if (await client.getChainId() !== 5042) throw Error("Expected Arc Mainnet.");
  const data = policyCreationData();
  const block = await client.getBlockNumber({ cacheTime: 0 });
  const [{ data: runtime }, balance, price, gas] = await Promise.all([
    client.call({ account, data, blockNumber: block }), client.getBalance({ address: account, blockNumber: block }),
    client.getGasPrice(), client.estimateGas({ account, data }),
  ]);
  if (!runtime || keccak256(runtime) !== releaseHash) throw Error("The compiled contract differs from the tested Arc release.");
  return { block, balance, gas, estimatedCost: gas * price, data };
}

export async function verifyPolicyAddress(client, address, blockNumber) {
  const code = await client.getCode({ address, blockNumber });
  if (!code || keccak256(code) !== releaseHash) throw Error("Deployed runtime differs from the tested release.");
}

if (import.meta.main) {
  const [from, deployed] = process.argv.slice(2);
  if (!from) throw Error("Usage: node scripts/check-policy-deployment.mjs <public-deployer-address> [deployed-v2-address]");
  const client = releaseClient();
  const quote = await deploymentQuote(client, getAddress(from));
  console.log(`Arc block ${quote.block}. Compiled V2 runtime hash ${releaseHash}.`);
  if (deployed) {
    await verifyPolicyAddress(client, getAddress(deployed), quote.block);
    console.log(`Verified ${getAddress(deployed)} against the compiled V2 release.`);
  } else {
    console.log(`Estimated deployment ${quote.gas} gas, ${formatEther(quote.estimatedCost)} USDC at the current gas price. Public deployer balance ${formatEther(quote.balance)} USDC.`);
  }
}
