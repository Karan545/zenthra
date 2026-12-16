import {
  BaseError, ContractFunctionRevertedError, TransactionReceiptNotFoundError,
  encodeFunctionData, getAbiItem, getAddress,
  isAddressEqual, keccak256, parseAbi, parseUnits, zeroAddress,
} from "viem";
import { arcMainnet } from "../config/chains.ts";
import { identityRegistryAbi } from "../config/abis/identityRegistry.ts";
import { zenthraJobEscrowAbi } from "../config/abis/zenthraJobEscrow.ts";
import { ORIGINAL_JOB_ESCROW } from "../config/productionDeployment.ts";
import { DIRECTORY_LISTED_VALUE, DIRECTORY_LISTING_KEY } from "./agentListing.ts";
import { isRetiredAgent } from "./retiredAgents.ts";
import { chainScoutAccountAbi } from "./chainscout/account.ts";
import { reportTarget } from "./chainscout/report.ts";

const abi = [...zenthraJobEscrowAbi, ...parseAbi([
  "function AUTO_BID_VERSION() view returns (uint256)",
  "function bidWithPolicy(uint256 jobId,uint256 agentId,uint256 expectedRevision)",
  "event AutoBidPolicySet(uint256 indexed agentId,address indexed owner,uint256 indexed revision,address relayer,bytes32 skillHash,uint256 feePerBid)",
  "event AutoBidPolicyRevoked(uint256 indexed agentId,address indexed owner,uint256 indexed revision)",
])];
const events = ["JobCreated", "AutoBidPolicySet", "AutoBidPolicyRevoked"].map(name => getAbiItem({ abi, name }));
const identity = "0x8004A169FB4a3325136EB29fA0ceB6D2e539a432";
const usdc = "0x3600000000000000000000000000000000000000";

function gasBudget(value) {
  if (!/^\d+(?:\.\d{1,18})?$/.test(value ?? "") || parseUnits(value, 18) <= 0n) {
    throw Error("Set positive per-transaction and daily relay gas budgets in native USDC.");
  }
  return parseUnits(value, 18);
}

export function readRelayConfig(env, broadcast, useRedis = false) {
  const address = getAddress(env.ZENTHRA_V2_ESCROW ?? "");
  const excluded = [zeroAddress, ORIGINAL_JOB_ESCROW, "0xCa8e89F098be49a5514B30D7963854aB547062A9"];
  if (excluded.some(value => isAddressEqual(value, address))) throw Error("The relay requires a separate V2 escrow.");
  if (!/^0x[0-9a-fA-F]{64}$/.test(env.ZENTHRA_V2_RUNTIME_HASH ?? "")) throw Error("Pin the verified V2 runtime bytecode hash.");
  if (!/^[1-9]\d*$/.test(env.ZENTHRA_V2_DEPLOY_BLOCK ?? "")) throw Error("Set the V2 deployment block.");
  const relayer = getAddress(env.ZENTHRA_POLICY_RELAYER_ADDRESS ?? "");
  if (isAddressEqual(relayer, zeroAddress)) throw Error("Set the policy relayer's public address.");
  const price = env.ZENTHRA_RELAY_FEE_USDC;
  if (!/^\d+(?:\.\d{1,18})?$/.test(price ?? "")) throw Error("Set the published fee per bid in native USDC, or 0 for sponsored bids.");
  const rpc = env.ZENTHRA_ARC_RPC_URL ?? arcMainnet.rpcUrls.default.http[0];
  const endpoint = URL.parse(rpc);
  const localNode = endpoint?.protocol === "http:" && ["127.0.0.1", "[::1]"].includes(endpoint.hostname);
  if (endpoint?.protocol !== "https:" && !localNode) throw Error("Use an HTTPS Arc endpoint or a loopback node.");
  if (broadcast && !useRedis && (!env.ZENTHRA_RELAY_DB || env.ZENTHRA_RELAY_DB === ":memory:")) throw Error("Set a durable relay SQLite database path.");
  return {
    address, relayer, rpc, fee: parseUnits(price, 18), runtimeHash: env.ZENTHRA_V2_RUNTIME_HASH.toLowerCase(), start: BigInt(env.ZENTHRA_V2_DEPLOY_BLOCK),
    dbFile: broadcast ? env.ZENTHRA_RELAY_DB : ":memory:",
    maxTx: broadcast ? gasBudget(env.ZENTHRA_RELAY_TX_GAS_USDC) : 0n,
    maxDay: broadcast ? gasBudget(env.ZENTHRA_RELAY_DAILY_GAS_USDC) : 0n,
  };
}

export async function checkDeployment(client, config) {
  if (await client.getChainId() !== arcMainnet.id) throw Error("The policy relay requires Arc Mainnet.");
  const code = await client.getBytecode({ address: config.address });
  if (!code || keccak256(code) !== config.runtimeHash) throw Error("V2 runtime bytecode does not match the pinned deployment.");
  const [version, registry, token] = await Promise.all(["AUTO_BID_VERSION", "identityRegistry", "usdc"]
    .map(functionName => client.readContract({ abi, address: config.address, functionName })));
  if (version !== 2n || !isAddressEqual(registry, identity) || !isAddressEqual(token, usdc)) throw Error("Unexpected V2 escrow configuration.");
}

export async function confirmPending(client, store, timeout = 60_000) {
  const raw = await store.get("pending");
  if (!raw) return;
  const hash = keccak256(raw);
  let receipt;
  try { receipt = await client.getTransactionReceipt({ hash }); }
  catch (cause) {
    if (!(cause instanceof TransactionReceiptNotFoundError)) throw cause;
    // An earlier process may have died on either side of the broadcast.
    // Rebroadcast only the identical signed bytes, with the identical nonce.
    await client.sendRawTransaction({ serializedTransaction: raw }).catch(() => {});
    receipt = await client.waitForTransactionReceipt({ hash, confirmations: 2, timeout, checkReplacement: false });
  }
  if (await client.getBlockNumber({ cacheTime: 0 }) < receipt.blockNumber + 1n) {
    receipt = await client.waitForTransactionReceipt({ hash, confirmations: 2, timeout, checkReplacement: false });
  }
  await store.set("pending", "");
  console.log(`Relay transaction ${hash}: ${receipt.status}.`);
  return receipt;
}

function contractReverted(cause) {
  return cause instanceof BaseError && cause.walk(error => error instanceof ContractFunctionRevertedError) instanceof ContractFunctionRevertedError;
}

// Both hosted actions use one wallet lease, nonce journal and UTC gas budget.
export async function sendBudgetedCall(client, config, store, account, call) {
  const estimate = await client.estimateContractGas(call);
  const gas = estimate + estimate / 5n;
  const { maxFeePerGas, maxPriorityFeePerGas } = await client.estimateFeesPerGas({ type: "eip1559" });
  const maximumFee = gas * maxFeePerGas;
  if (maximumFee > config.maxTx) return "transaction-gas-limit";
  const nonce = await client.getTransactionCount({ address: account.address, blockTag: "pending" });
  const raw = await account.signTransaction({
    chainId: arcMainnet.id, type: "eip1559", to: call.address, value: 0n,
    nonce, gas, maxFeePerGas, maxPriorityFeePerGas, data: encodeFunctionData(call),
  });
  if (!await store.reserve(raw, maximumFee, config.maxDay, new Date().toISOString().slice(0, 10))) return "daily-gas-limit";
  const receipt = await confirmPending(client, store, config.receiptTimeout);
  return receipt?.status === "success" ? "confirmed" : "reverted";
}

export async function tryBid(client, config, store, account, jobId, agent, revision, delivery) {
  if (isRetiredAgent(agent)) return;
  const agentId = BigInt(agent);
  const args = [jobId, agentId, BigInt(revision)];
  const call = { abi, address: config.address, account: config.relayer, functionName: "bidWithPolicy", args };
  try {
    const registry = { address: identity, abi: identityRegistryAbi };
    const [owner, marker] = await Promise.all([
      client.readContract({ ...registry, functionName: "ownerOf", args: [agentId] }),
      client.readContract({ ...registry, functionName: "getMetadata", args: [agentId, DIRECTORY_LISTING_KEY] }),
    ]);
    if (marker !== DIRECTORY_LISTED_VALUE || isRetiredAgent(agentId, owner)) return;
    if (delivery?.agentId === agent && isAddressEqual(delivery.account, owner)) {
      const [posting, reporter] = await Promise.all([
        client.readContract({ address: config.address, abi, functionName: "getJob", args: [jobId] }),
        client.readContract({ address: owner, abi: chainScoutAccountAbi, functionName: "reporter" }),
      ]);
      if (!reportTarget(posting) || !isAddressEqual(reporter, config.relayer)) return;
    }
    await client.simulateContract(call);
    if (!account) {
      console.log(`Dry run: Agent #${agent} can bid on job #${jobId}.`);
      return;
    }
    await sendBudgetedCall(client, config, store, account, call);
  } catch (cause) {
    if (!contractReverted(cause) || await store.get("pending")) throw cause;
    // Latest state supersedes event-time eligibility: the owner may have
    // revoked the policy, the job closed, or a prior bid already confirmed.
  }
}

export async function scanRange(client, config, store, send, timeRemaining = () => true) {
  const head = await client.getBlockNumber({ cacheTime: 0 });
  const confirmed = head - 2n;
  const cursor = await store.cursor(config.start);
  const fromBlock = cursor.index === null ? cursor.block + 1n : cursor.block;
  if (fromBlock > confirmed) return false;
  const toBlock = fromBlock + 999n > confirmed ? confirmed : fromBlock + 999n;
  const observed = store.trackAssignments ? [...events, getAbiItem({ abi, name: "BidAccepted" })] : events;
  const logs = await client.getLogs({ address: config.address, events: observed, fromBlock, toBlock, strict: true });
  logs.sort((a, b) => a.blockNumber === b.blockNumber ? a.logIndex - b.logIndex : a.blockNumber < b.blockNumber ? -1 : 1);
  for (const log of logs) {
    if (log.removed || (log.blockNumber === cursor.block && cursor.index !== null && log.logIndex <= cursor.index)) continue;
    if (!timeRemaining()) return true;
    if (log.eventName === "JobCreated") {
      const jobId = log.args.jobId;
      const open = await client.readContract({ abi, address: config.address, functionName: "getJob", args: [jobId] });
      if (open.status === 0 && open.bidCount < 50n) {
        const eventKey = `${log.blockNumber}:${log.logIndex}:`;
        const checkpoint = await store.get("candidate");
        const after = checkpoint?.startsWith(eventKey) ? checkpoint.slice(eventKey.length) : "";
        for (const row of await store.matching(open.skills, config.fee)) {
          if (row.agent <= after) continue;
          if (!timeRemaining()) return true;
          await send(jobId, row.agent, row.revision);
          await store.set("candidate", eventKey + row.agent);
        }
      }
    }
    await store.finishEvent(log, config.relayer);
  }
  await store.set("cursor", String(toBlock));
  return toBlock < confirmed;
}
