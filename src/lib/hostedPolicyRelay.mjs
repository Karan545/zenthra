import { createPublicClient, isAddressEqual, parseEventLogs } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { arcMainnet } from "../config/chains.ts";
import { arcRpcTransport, providerErrorCode } from "./arcRpcTransport.mjs";
import { zenthraJobEscrowAbi } from "../config/abis/zenthraJobEscrow.ts";
import { redisCommand } from "./redis.ts";
import { checkDeployment, confirmPending, readRelayConfig, scanRange, tryBid } from "./policyBidRelay.mjs";
import { RedisPolicyRelayStore } from "./policyRelayRedis.mjs";
import { activeEnrollment, deliveryController } from "./chainscout/enrollment.mjs";

export const hostedRelayEnabled = () => process.env.ZENTHRA_POLICY_RELAY_MODE === "hosted";

export function hostedRelayConfig() {
  const env = process.env;
  return { ...readRelayConfig({ ...env,
    ZENTHRA_V2_ESCROW: env.NEXT_PUBLIC_ZENTHRA_AUTOBID_ESCROW_ADDRESS,
    ZENTHRA_V2_RUNTIME_HASH: env.NEXT_PUBLIC_ZENTHRA_AUTOBID_RUNTIME_HASH,
    ZENTHRA_POLICY_RELAYER_ADDRESS: env.NEXT_PUBLIC_ZENTHRA_AUTOBID_RELAYER,
    ZENTHRA_RELAY_FEE_USDC: env.NEXT_PUBLIC_ZENTHRA_AUTOBID_FEE_USDC,
  }, true, true), receiptTimeout: 8_000 };
}

export function hostedRelayClient(config) {
  const options = { retryCount: 0, timeout: 4_000, fetchOptions: { cache: "no-store" } };
  const transport = arcRpcTransport(config.rpc, options);
  return createPublicClient({ chain: arcMainnet, pollingInterval: 700, batch: { multicall: true }, transport });
}

export function hostedRelaySigner(config) {
  const account = privateKeyToAccount(process.env.ZENTHRA_POLICY_RELAYER_KEY ?? "");
  if (!isAddressEqual(account.address, config.relayer)) throw Error("The service signer does not match the published wallet.");
  return account;
}

export class HostedRelayError extends Error {
  constructor(stage, cause) {
    super("Automatic bidding is temporarily unavailable.");
    this.stage = stage;
    this.providerCode = providerErrorCode(cause);
    this.kind = /^[A-Za-z]{1,45}Error$/.test(cause?.name) ? cause.name : "Error";
  }
}

// A caller can wake the confirmed-chain scan, never specify a bid, a price, or a payee.
export async function postedPolicyJob(hash) {
  const config = hostedRelayConfig();
  const client = hostedRelayClient(config);
  const receipt = await client.getTransactionReceipt({ hash });
  if (receipt.status !== "success") return false;
  const matching = receipt.logs.filter(log => isAddressEqual(log.address, config.address));
  return parseEventLogs({ abi: zenthraJobEscrowAbi, eventName: "JobCreated", logs: matching }).length > 0;
}

export async function runHostedPolicyRelay(wakeHash, command = redisCommand) {
  if (!hostedRelayEnabled()) return { enabled: false };
  const config = hostedRelayConfig();
  const client = hostedRelayClient(config);
  const account = hostedRelaySigner(config);
  if (wakeHash) await client.waitForTransactionReceipt({ hash: wakeHash, confirmations: 3, timeout: 10_000 });
  const store = new RedisPolicyRelayStore(config, command);
  if (!await store.acquire()) return { enabled: true, busy: true };
  let stage = "verify_escrow";
  try {
    await checkDeployment(client, config);
    stage = "confirm_pending";
    await confirmPending(client, store, config.receiptTimeout);
    stage = "scan_jobs";
    const chainScout = await activeEnrollment(deliveryController(), command);
    const end = Date.now() + 23_000;
    const timeRemaining = () => Date.now() < end;
    let behind;
    do {
      behind = await scanRange(client, config, store, (job, agent, revision) =>
        tryBid(client, config, store, account, job, agent, revision, chainScout), timeRemaining);
    } while (behind && timeRemaining());
    return { enabled: true, busy: false, caughtUp: !behind };
  } catch (error) {
    throw new HostedRelayError(stage, error);
  } finally { await store.close(); }
}
