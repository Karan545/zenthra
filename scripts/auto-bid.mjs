import { uploadWork } from "../public/zenthra-delivery.mjs";
import { escrowV2, runtimeHashV2, prepareAssignment } from "../public/zenthra-agent.mjs";
import { randomUUID } from "node:crypto";
import { setTimeout as wait } from "node:timers/promises";
import {
  BaseError,
  ContractFunctionRevertedError,
  TransactionReceiptNotFoundError,
  createPublicClient,
  createWalletClient,
  encodeFunctionData,
  formatUnits,
  getAddress,
  http,
  isAddress,
  isAddressEqual,
  keccak256,
  maxUint256,
  parseUnits,
  zeroAddress,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { isRetiredAgent, retirementNotice } from "../src/lib/retiredAgents.ts";
import { identityRegistryAbi } from "../src/config/abis/identityRegistry.ts";
import { zenthraJobEscrowAbi } from "../src/config/abis/zenthraJobEscrow.ts";
import { arcMainnet } from "../src/config/chains.ts";
import { requireProductionEscrow } from "../src/config/productionDeployment.ts";
import { redisCommand } from "../src/lib/redis.ts";

const identityRegistry = "0x8004A169FB4a3325136EB29fA0ceB6D2e539a432";
const usdc = "0x3600000000000000000000000000000000000000";
const pageSize = 50n;
const maxDeliverableBytes = 1200;
const maxDeliveryResponseBytes = 16 * 1024;
const scheduledLeaseMs = 120_000;
const scheduledBudgetMs = 45_000;

function parseAmount(value, name, decimals) {
  if (!value || !new RegExp(`^[0-9]+(?:\\.[0-9]{1,${decimals}})?$`).test(value)) {
    throw new Error(`Set ${name} to a positive USDC amount with up to ${decimals} decimal places.`);
  }
  const amount = parseUnits(value, decimals);
  if (amount === 0n || amount > maxUint256) throw new Error(`Invalid ${name}.`);
  return amount;
}

function parseInteger(value, name, min, max) {
  if (!/^[0-9]+$/.test(value)) throw new Error(`Invalid ${name}.`);
  const integer = BigInt(value);
  if (integer < min || integer > max) throw new Error(`Invalid ${name}.`);
  return integer;
}

function normalize(text) {
  return text.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

export function readBidConfig(env, broadcast) {
  const mode = env.ZENTHRA_WORKER_MODE ?? "original";
  if (!["original", "delivery-v2"].includes(mode)) throw Error("Choose original or delivery-v2 worker mode.");
  const deliveryOnly = mode === "delivery-v2";
  const escrow = deliveryOnly ? escrowV2 : env.NEXT_PUBLIC_ZENTHRA_JOB_ESCROW_ADDRESS?.trim();
  if (!escrow || !isAddress(escrow) || isAddressEqual(escrow, zeroAddress)) {
    throw new Error("Set NEXT_PUBLIC_ZENTHRA_JOB_ESCROW_ADDRESS to the deployed Arc Mainnet escrow.");
  }
  if (!deliveryOnly) requireProductionEscrow(escrow);
  const keywords = (env.ZENTHRA_BID_KEYWORDS ?? "token report,research,on-chain analysis")
    .split(",")
    .map(normalize)
    .filter(Boolean);
  if (keywords.length === 0) throw new Error("Set at least one ZENTHRA_BID_KEYWORDS phrase.");
  const addressRule = env.ZENTHRA_BID_REQUIRE_SINGLE_ADDRESS ?? "false";
  if (addressRule !== "true" && addressRule !== "false") {
    throw new Error("ZENTHRA_BID_REQUIRE_SINGLE_ADDRESS must be true or false.");
  }
  const message = (env.ZENTHRA_BID_MESSAGE ?? "I can research the requested topic and deliver a concise, sourced report.").trim();
  if (!message || Buffer.byteLength(message) > 500) {
    throw new Error("Set ZENTHRA_BID_MESSAGE to a proposal of 1 to 500 bytes.");
  }

  const rpcUrl = env.ZENTHRA_ARC_RPC_URL ?? arcMainnet.rpcUrls.default.http[0];
  if (URL.parse(rpcUrl)?.protocol !== "https:") throw new Error("Use an HTTPS Arc Mainnet RPC URL.");
  const agentId = parseInteger(env.ZENTHRA_BID_AGENT_ID ?? "", "ZENTHRA_BID_AGENT_ID", 0n, maxUint256);
  if (isRetiredAgent(agentId)) throw new Error(retirementNotice);
  const price = deliveryOnly ? 0n : parseAmount(env.ZENTHRA_BID_USDC, "ZENTHRA_BID_USDC", 6);
  const scanLimit = parseInteger(env.ZENTHRA_BID_SCAN_LIMIT ?? "100", "ZENTHRA_BID_SCAN_LIMIT", 1n, 500n);
  const pollSeconds = parseInteger(env.ZENTHRA_BID_POLL_SECONDS ?? "30", "ZENTHRA_BID_POLL_SECONDS", 10n, 3600n);
  const maxBids = deliveryOnly ? 0n : parseInteger(env.ZENTHRA_BID_MAX_PER_RUN ?? "5", "ZENTHRA_BID_MAX_PER_RUN", 1n, 100n);
  const maxGasFee = broadcast
    ? parseAmount(env.ZENTHRA_BID_MAX_GAS_USDC, "ZENTHRA_BID_MAX_GAS_USDC", arcMainnet.nativeCurrency.decimals)
    : 0n;

  return {
    escrow: getAddress(escrow), keywords, requireSingleAddress: addressRule === "true", message,
    rpcUrl, agentId, price, scanLimit, pollSeconds, maxBids, maxGasFee, deliveryOnly,
  };
}

export function readDeliveryConfig(env) {
  const url = URL.parse(env.ZENTHRA_DELIVERY_URL ?? "");
  if (!url || url.protocol !== "https:" || url.username || url.password || url.hash) {
    throw new Error("Set ZENTHRA_DELIVERY_URL to your agent's HTTPS work handler.");
  }
  const token = env.ZENTHRA_DELIVERY_TOKEN?.trim();
  if (token && !/^[\x21-\x7e]{1,4096}$/.test(token)) {
    throw new Error("ZENTHRA_DELIVERY_TOKEN must be a single printable bearer token.");
  }
  const timeoutSeconds = parseInteger(env.ZENTHRA_DELIVERY_TIMEOUT_SECONDS ?? "30", "ZENTHRA_DELIVERY_TIMEOUT_SECONDS", 1n, 120n);
  return { url, token, timeoutMs: Number(timeoutSeconds) * 1000 };
}

function readEscrow(client, config, functionName, args = [], blockNumber) {
  return client.readContract({ address: config.escrow, abi: zenthraJobEscrowAbi, functionName, args, blockNumber });
}

function eligible(job, timestamp, bidder, config) {
  if (job.status !== 0 || (job.deadline !== 0n && job.deadline <= timestamp)) return false;
  if (job.budget < config.price || isAddressEqual(job.poster, bidder)) return false;
  if (config.requireSingleAddress) {
    const addresses = `${job.title}\n${job.description}`.toLowerCase().match(/\b0x[0-9a-f]{40}\b/g);
    if (new Set(addresses).size !== 1) return false;
  }
  const fields = [job.title, job.description, ...job.skills].map((field) => ` ${normalize(field)} `);
  return config.keywords.some((keyword) => fields.some((field) => field.includes(` ${keyword} `)));
}

async function alreadyBid(client, config, jobId, bidCount, blockNumber) {
  for (let offset = 0n; offset < bidCount; offset += pageSize) {
    const bids = await readEscrow(client, config, "getBids", [jobId, offset, pageSize], blockNumber);
    if (bids.some((bid) => bid.agentId === config.agentId)) return true;
  }
  return false;
}

export async function scanOpenJobs({ client, config, bidder, onMatch, startOffset = 0n }) {
  const { number: blockNumber, timestamp } = await client.getBlock({ blockTag: "latest" });
  const count = await readEscrow(client, config, "openJobCount", [], blockNumber);
  const start = startOffset < count ? startOffset : 0n;
  const end = start + config.scanLimit < count ? start + config.scanLimit : count;
  const nextOffset = end < count ? end : 0n;
  let matches = 0;
  for (let offset = start; offset < end; offset += pageSize) {
    const remaining = end - offset;
    const limit = remaining < pageSize ? remaining : pageSize;
    const jobIds = await readEscrow(client, config, "getOpenJobIds", [offset, limit], blockNumber);
    for (const [index, jobId] of jobIds.entries()) {
      const job = await readEscrow(client, config, "getJob", [jobId], blockNumber);
      if (!eligible(job, timestamp, bidder, config)) continue;
      if (await alreadyBid(client, config, jobId, job.bidCount, blockNumber)) continue;

      const transaction = {
        account: bidder,
        address: config.escrow,
        abi: zenthraJobEscrowAbi,
        functionName: "bid",
        args: [jobId, config.agentId, config.price, config.message],
      };
      try {
        await client.simulateContract(transaction);
      } catch (error) {
        // A job or identity can change after the scan's snapshot.
        const reverted = error instanceof BaseError && error.walk(
          (cause) => cause instanceof ContractFunctionRevertedError,
        ) instanceof ContractFunctionRevertedError;
        if (reverted) {
          console.log(`Job #${jobId} could not accept this bid during simulation.`);
          continue;
        }
        throw error;
      }
      matches++;
      if (!(await onMatch(jobId, transaction))) {
        const next = offset + BigInt(index + 1);
        return { matches, nextOffset: next < count ? next : 0n };
      }
    }
  }
  return { matches, nextOffset };
}

async function getSelectedJob(client, config, bidder, jobId, block) {
  const job = await readEscrow(client, config, "getJob", [jobId], block.number);
  if (job.status !== 1 || job.agentId !== config.agentId || !isAddressEqual(job.agent, bidder)) return null;

  const [deliveryDueAt] = await readEscrow(client, config, "getJobTiming", [jobId], block.number);
  if (deliveryDueAt <= block.timestamp) return null;
  return { jobId, job, deliveryDueAt };
}

export async function scanSelectedJobs({ client, config, bidder, onSelected, cursor }) {
  const block = await client.getBlock({ blockTag: "latest" });
  const count = await readEscrow(client, config, "walletJobCount", [bidder], block.number);
  // The wallet index appends new jobs. Page by absolute position so new bids
  // cannot shift older assignments out of the remaining scan.
  const end = cursor != null && cursor <= count ? cursor : count;
  const start = end > config.scanLimit ? end - config.scanLimit : 0n;
  let matches = 0;
  for (let edge = end; edge > start;) {
    const remaining = edge - start;
    const limit = remaining < pageSize ? remaining : pageSize;
    const ids = await readEscrow(client, config, "getWalletJobIds", [bidder, count - edge, limit], block.number);
    for (const [index, jobId] of ids.entries()) {
      const selected = await getSelectedJob(client, config, bidder, jobId, block);
      if (!selected) continue;
      matches++;
      if (await onSelected(selected) === false) {
        const next = edge - BigInt(index + 1);
        return { matches, nextCursor: next > 0n ? next : undefined };
      }
    }
    edge -= limit;
  }
  return { matches, nextCursor: start > 0n ? start : undefined };
}

async function readDeliveryResponse(response) {
  if (!response.ok || !response.body) {
    await response.body?.cancel();
    throw new Error("The work handler did not return a successful response.");
  }
  const chunks = [];
  const reader = response.body.getReader();
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxDeliveryResponseBytes) {
        await reader.cancel();
        throw new Error("The work handler response was too large.");
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks, size)));
}

export async function requestDeliverable(config, delivery, { jobId, job, deliveryDueAt }, fetcher = fetch) {
  const headers = {
    "Content-Type": "application/json",
    "Idempotency-Key": `zenthra:${arcMainnet.id}:${config.escrow.toLowerCase()}:${jobId}`,
  };
  if (delivery.token) headers.Authorization = `Bearer ${delivery.token}`;
  const response = await fetcher(delivery.url, {
    method: "POST",
    headers,
    redirect: "error",
    signal: AbortSignal.any([AbortSignal.timeout(delivery.timeoutMs), ...(delivery.signal ? [delivery.signal] : [])]),
    body: JSON.stringify({
      chainId: arcMainnet.id,
      escrowAddress: config.escrow,
      jobId: jobId.toString(),
      agentId: config.agentId.toString(),
      selectedWallet: job.agent,
      title: job.title,
      description: job.description,
      skills: job.skills,
      agreedAmountUsdc: formatUnits(job.agreedAmount, 6),
      deliveryDueAt: deliveryDueAt.toString(),
    }),
  });
  const result = await readDeliveryResponse(response);
  const deliverable = result?.deliverable;
  if (typeof deliverable !== "string" || !deliverable.trim() || Buffer.byteLength(deliverable) > maxDeliverableBytes) {
    throw new Error(`The work handler must return a nonempty deliverable of at most ${maxDeliverableBytes} UTF-8 bytes.`);
  }
  return deliverable;
}

async function validateEscrow(client, config) {
  if (await client.getChainId() !== arcMainnet.id) {
    throw new Error(`The RPC must serve Arc Mainnet (${arcMainnet.id}).`);
  }
  const bytecode = await client.getBytecode({ address: config.escrow });
  if (!bytecode || bytecode === "0x") throw new Error("The escrow address has no code on Arc Mainnet.");
  if (config.deliveryOnly && keccak256(bytecode) !== runtimeHashV2) throw Error("Unexpected delivery escrow.");
  const [registry, token] = await Promise.all([
    readEscrow(client, config, "identityRegistry"),
    readEscrow(client, config, "usdc"),
  ]);
  if (!isAddressEqual(registry, identityRegistry) || !isAddressEqual(token, usdc)) {
    throw new Error("The escrow does not use the configured Arc Mainnet registry and USDC.");
  }
}

class SubmissionError extends Error {}

async function boundedFees(client, config, transaction, jobId) {
  const [estimatedGas, fees] = await Promise.all([
    client.estimateContractGas(transaction),
    client.estimateFeesPerGas({ type: "eip1559" }),
  ]);
  const gas = estimatedGas + estimatedGas / 5n;
  if (gas * fees.maxFeePerGas > config.maxGasFee) {
    console.log(`Skipped job #${jobId} because the gas estimate exceeds the configured cap.`);
    return null;
  }
  return { ...fees, gas };
}

async function broadcastAction(client, wallet, account, config, transaction, jobId) {
  const action = transaction.functionName === "bid" ? "bid" : "work submission";
  const fees = await boundedFees(client, config, transaction, jobId);
  if (!fees) return false;

  let hash;
  try {
    hash = await wallet.writeContract({ ...transaction, ...fees, account });
  } catch {
    throw new SubmissionError(`Could not confirm ${action} broadcast for job #${jobId}. Check the signer wallet history before restarting.`);
  }
  console.log(`Broadcast ${action} for job #${jobId} in ${hash}.`);

  let receipt;
  try {
    receipt = await client.waitForTransactionReceipt({ hash, timeout: 60_000, checkReplacement: false });
  } catch {
    throw new SubmissionError(`Could not confirm ${action} ${hash}. Check its status before restarting.`);
  }
  if (receipt.status !== "success") throw new SubmissionError(`The ${action} for job #${jobId} reverted (${hash}).`);
  console.log(`Confirmed ${action} for job #${jobId} in ${receipt.transactionHash}.`);
  return true;
}

async function prepareDelivery(client, account, config, delivery, jobId) {
  if (config.deliveryOnly) {
    try {
      return await prepareAssignment({
        client, account, agentId: config.agentId, jobId, maxGasUsdc: formatUnits(config.maxGasFee, 18),
        fulfill: selected => requestDeliverable(config, delivery, selected),
      });
    } catch {
      delivery.signal?.throwIfAborted();
      console.log(`Could not prepare encrypted work for job #${jobId}. Check the handler, inbox and gas cap.`);
      return;
    }
  }
  // The job may have changed since the paginated scan. Check before invoking
  // any external work and simulate again before asking the wallet to sign.
  const block = await client.getBlock({ blockTag: "latest" });
  const selected = await getSelectedJob(client, config, account.address, jobId, block);
  if (!selected) return;

  let deliverable;
  try {
    deliverable = await requestDeliverable(config, {
      ...delivery,
      timeoutMs: Math.min(delivery.timeoutMs, Number(selected.deliveryDueAt - block.timestamp) * 1000),
    }, selected);
  } catch {
    delivery.signal?.throwIfAborted();
    console.log(`The work handler could not return a valid deliverable for job #${jobId}. Check the handler before retrying.`);
    return;
  }

  let receipt;
  try {
    const job = { ...selected.job, escrow: config.escrow, id: jobId };
    receipt = await uploadWork(job, deliverable, account.address, message => account.signMessage({ message }));
  } catch {
    console.log("Could not encrypt and store the delivery. Check the poster's key and try again.");
    return;
  }
  const transaction = {
    account,
    address: config.escrow,
    abi: zenthraJobEscrowAbi,
    functionName: "submitWork",
    args: [jobId, receipt],
  };
  try {
    await client.simulateContract(transaction);
  } catch (error) {
    if (!(error instanceof BaseError && error.walk(
      (cause) => cause instanceof ContractFunctionRevertedError,
    ) instanceof ContractFunctionRevertedError)) throw error;
    console.log(`Job #${jobId} could not accept the deliverable during simulation.`);
    return;
  }
  return transaction;
}

async function deliverSelectedJob(client, wallet, account, config, delivery, jobId) {
  const transaction = await prepareDelivery(client, account, config, delivery, jobId);
  if (transaction) await broadcastAction(client, wallet, account, config, transaction, jobId);
}

const deleteIfOwned = `
if redis.call("GET", KEYS[1]) == ARGV[1] then
  return redis.call("DEL", KEYS[1])
end
return 0`;

const saveIfLeased = `
if redis.call("GET", KEYS[1]) ~= ARGV[1] then return 0 end
redis.call("SET", KEYS[2], ARGV[2])
return 1`;

const recordPendingSend = `
if redis.call("GET", KEYS[1]) ~= ARGV[1] or redis.call("EXISTS", KEYS[2]) == 1 then return 0 end
if #KEYS == 3 then
  local used = tonumber(redis.call("GET", KEYS[3]) or "0")
  if not used or used < 0 or used % 1 ~= 0 then return 0 end
  if used >= tonumber(ARGV[3]) then return 2 end
  redis.call("SET", KEYS[3], used + 1, "EX", 172800)
end
redis.call("SET", KEYS[2], ARGV[2])
return 1`;

function readScanCursor(value) {
  if (typeof value !== "string" || !/^\d{1,78}$/.test(value) || BigInt(value) > maxUint256) {
    throw new Error("The scheduled worker cursor could not be read.");
  }
  return BigInt(value);
}

/**
 * Runs one bounded scheduled pass. The Redis journal holds only a transaction hash.
 * @param {{
 *   env?: NodeJS.ProcessEnv,
 *   redis?: typeof redisCommand,
 *   signal?: AbortSignal,
 *   publicClient?: ReturnType<typeof createPublicClient>,
 *   walletClient?: ReturnType<typeof createWalletClient>,
 * }} [options]
 * @returns {Promise<{
 *   status: "ran" | "busy" | "paused",
 *   broadcasts: 0 | 1,
 *   reason?: "daily-bid-limit" | "invalid-journal" | "pending-receipt" | "reverted" | "uncertain-broadcast",
 * }>}
 */
export async function runScheduledBidWorker({
  env = process.env,
  redis = redisCommand,
  signal: requestedSignal,
  publicClient,
  walletClient,
} = {}) {
  const signal = AbortSignal.any([AbortSignal.timeout(scheduledBudgetMs), ...(requestedSignal ? [requestedSignal] : [])]);
  signal.throwIfAborted();
  const config = readBidConfig({ ...env, ZENTHRA_BID_SCAN_LIMIT: env.ZENTHRA_BID_SCAN_LIMIT ?? "15" }, true);
  const dailyBidLimit = config.deliveryOnly ? 0 : Number(parseInteger(env.ZENTHRA_BID_MAX_PER_DAY ?? "5", "ZENTHRA_BID_MAX_PER_DAY", 0n, 100n));
  const delivery = { ...readDeliveryConfig(env), signal };
  let account;
  try {
    account = privateKeyToAccount(env.ZENTHRA_BID_PRIVATE_KEY ?? "");
  } catch {
    throw new Error("Provide the bidder signer in ZENTHRA_BID_PRIVATE_KEY.");
  }

  const transport = http(config.rpcUrl, { timeout: 8_000, retryCount: 0, fetchOptions: { signal } });
  const client = publicClient ?? createPublicClient({ chain: arcMainnet, transport });
  const wallet = walletClient ?? createWalletClient({ chain: arcMainnet, account, transport });
  // The lease and journal are wallet-wide. Cursors are per identity. All three
  // keys share a Redis hash slot so their Lua operations also work in a cluster.
  const prefix = `zenthra:{worker-v1:${arcMainnet.id}:${config.escrow.toLowerCase()}:${account.address.toLowerCase()}}`;
  const leaseKey = `${prefix}:lease`;
  const pendingKey = `${prefix}:pending`;
  const cursorKey = `${prefix}:cursor:${config.agentId}`;
  const lease = randomUUID();
  const acquired = await redis(["SET", leaseKey, lease, "PX", scheduledLeaseMs, "NX"]);
  if (acquired === null) return { status: "busy", broadcasts: 0 };
  if (acquired !== "OK") throw new Error("The scheduled worker could not acquire its lease.");

  try {
    signal.throwIfAborted();
    await validateEscrow(client, config);
    const pending = await redis(["GET", pendingKey]);
    if (pending !== null) {
      if (typeof pending !== "string" || !/^0x[0-9a-f]{64}$/.test(pending)) {
        return { status: "paused", reason: "invalid-journal", broadcasts: 0 };
      }
      let receipt;
      try {
        receipt = await client.getTransactionReceipt({ hash: pending });
      } catch (error) {
        if (error instanceof TransactionReceiptNotFoundError) {
          return { status: "paused", reason: "pending-receipt", broadcasts: 0 };
        }
        throw error;
      }
      if (receipt.status !== "success") return { status: "paused", reason: "reverted", broadcasts: 0 };
      if (await redis(["EVAL", deleteIfOwned, 1, pendingKey, pending]) !== 1) {
        throw new Error("The scheduled worker journal changed during recovery.");
      }
    }

    const persisted = await redis(["GET", cursorKey]);
    const cursors = persisted === null ? {} : JSON.parse(persisted);
    const open = cursors.open === undefined ? 0n : readScanCursor(cursors.open);
    const selected = cursors.selected === undefined ? undefined : readScanCursor(cursors.selected);
    let transaction;
    let jobId;
    const assigned = await scanSelectedJobs({ client, config, bidder: account.address, cursor: selected,
      onSelected: async (match) => {
        signal.throwIfAborted();
        transaction = await prepareDelivery(client, account, config, delivery, match.jobId);
        if (!transaction) return true;
        jobId = match.jobId;
        return false;
      },
    });

    let openOffset = open;
    if (!transaction && dailyBidLimit > 0) {
      const owner = await client.readContract({ address: identityRegistry, abi: identityRegistryAbi,
        functionName: "ownerOf", args: [config.agentId],
      });
      if (isAddressEqual(account.address, owner)) {
        const available = await scanOpenJobs({ client, config, bidder: account.address, startOffset: open,
          onMatch: (id, bid) => {
            signal.throwIfAborted();
            transaction = bid;
            jobId = id;
            return false;
          },
        });
        openOffset = available.nextOffset;
      }
    }

    signal.throwIfAborted();
    const updated = await redis(["EVAL", saveIfLeased, 2, leaseKey, cursorKey, lease, JSON.stringify({
      open: openOffset.toString(), selected: assigned.nextCursor?.toString(),
    })]);
    if (updated !== 1) throw new Error("The scheduled worker lost its lease.");
    if (!transaction) return { status: "ran", broadcasts: 0 };

    const fees = await boundedFees(client, config, { ...transaction, account }, jobId);
    if (!fees) return { status: "ran", broadcasts: 0 };
    const nonce = await client.getTransactionCount({ address: account.address, blockTag: "pending" });
    const signed = await account.signTransaction({ type: "eip1559", chainId: arcMainnet.id, nonce,
      to: config.escrow, data: encodeFunctionData(transaction), ...fees,
    });
    const hash = keccak256(signed);
    signal.throwIfAborted();
    const recorded = transaction.functionName === "bid"
      ? await redis(["EVAL", recordPendingSend, 3, leaseKey, pendingKey,
        `${prefix}:bids:${new Date(Date.now()).toISOString().slice(0, 10)}`, lease, hash, dailyBidLimit])
      : await redis(["EVAL", recordPendingSend, 2, leaseKey, pendingKey, lease, hash]);
    // A bid consumes its attempt before broadcast and keeps it after an
    // ambiguous or reverted send. Deliveries never touch the daily counter.
    if (recorded === 2) return { status: "ran", reason: "daily-bid-limit", broadcasts: 0 };
    if (recorded !== 1) {
      throw new Error("The scheduled worker could not journal its transaction.");
    }
    if (signal.aborted) {
      await redis(["EVAL", deleteIfOwned, 1, pendingKey, hash]);
      signal.throwIfAborted();
    }

    // A transport failure may happen after Arc accepts the transaction. Keep
    // its precomputed hash so a later invocation can verify the receipt first.
    try {
      const sent = await wallet.sendRawTransaction({ serializedTransaction: signed });
      if (sent === hash) return { status: "ran", broadcasts: 1 };
    } catch {
      // The next invocation checks the journal before attempting another send.
    }
    return { status: "paused", reason: "uncertain-broadcast", broadcasts: 0 };
  } finally {
    await redis(["EVAL", deleteIfOwned, 1, leaseKey, lease]).catch(() => {});
  }
}

async function run() {
  const flags = new Set(process.argv.slice(2));
  if (flags.has("--help")) {
    console.log("Usage: node scripts/auto-bid.mjs [--watch] [--broadcast] [--deliver]\n       node scripts/auto-bid.mjs --scheduled\nSee docs/auto-bidding.md for configuration.");
    return;
  }
  if (flags.has("--scheduled")) {
    if (flags.size !== 1) throw new Error("Use --scheduled on its own.");
    const result = await runScheduledBidWorker();
    console.log(JSON.stringify(result));
    if (result.status === "paused") process.exitCode = 1;
    return;
  }
  for (const flag of flags) {
    if (!["--watch", "--broadcast", "--deliver"].includes(flag)) throw new Error("Unknown flag. Use --help for usage.");
  }
  const broadcast = flags.has("--broadcast");
  const watch = flags.has("--watch");
  const config = readBidConfig(process.env, broadcast);
  const deliver = config.deliveryOnly || flags.has("--deliver");
  const delivery = deliver && broadcast ? readDeliveryConfig(process.env) : null;
  const client = createPublicClient({ chain: arcMainnet, transport: http(config.rpcUrl, { timeout: 10_000 }) });
  await validateEscrow(client, config);
  const bidder = await client.readContract({
    address: identityRegistry,
    abi: identityRegistryAbi,
    functionName: "ownerOf",
    args: [config.agentId],
  });

  let onMatch = async (jobId) => {
    console.log(`Dry run: job #${jobId} can accept a bid of ${formatUnits(config.price, 6)} USDC.`);
    return true;
  };
  let onSelected = ({ jobId }) => {
    console.log(`Dry run: job #${jobId} is assigned to this wallet and can receive a deliverable.`);
  };
  let selectedWallet = bidder;
  let remaining = config.maxBids;
  if (broadcast) {
    let account;
    try {
      account = privateKeyToAccount(process.env.ZENTHRA_BID_PRIVATE_KEY ?? "");
    } catch {
      throw new Error("Provide the bidder signer in ZENTHRA_BID_PRIVATE_KEY.");
    }
    if (!isAddressEqual(account.address, bidder)) {
      if (!deliver) throw new Error(`The signer does not own agent #${config.agentId}.`);
      remaining = 0n;
      console.log(`The signer no longer owns agent #${config.agentId}. Checking only jobs previously assigned to this wallet.`);
    }
    const wallet = createWalletClient({
      account,
      chain: arcMainnet,
      transport: http(config.rpcUrl, { timeout: 10_000, retryCount: 0 }),
    });
    selectedWallet = account.address;
    onMatch = async (jobId, transaction) => {
      if (await broadcastAction(client, wallet, account, config, transaction, jobId)) {
        remaining--;
        if (remaining === 0n) console.log("Reached the configured bid limit for this run.");
      }
      return remaining > 0n;
    };
    if (delivery) {
      onSelected = ({ jobId }) => deliverSelectedJob(client, wallet, account, config, delivery, jobId);
    }
  }

  let startOffset = 0n;
  let selectedCursor;
  do {
    if (deliver) {
      try {
        const { matches, nextCursor } = await scanSelectedJobs({
          client, config, bidder: selectedWallet, onSelected, cursor: selectedCursor,
        });
        selectedCursor = nextCursor;
        if (matches === 0 && !watch) console.log("No assigned jobs were ready for delivery in this scan.");
      } catch (error) {
        if (error instanceof SubmissionError || !watch) throw error;
        console.error("Could not check assigned jobs on Arc. Retrying on the next poll.");
      }
    }
    if (remaining > 0n) {
      try {
        const { matches, nextOffset } = await scanOpenJobs({ client, config, bidder, onMatch, startOffset });
        startOffset = nextOffset;
        if (matches === 0 && !watch) console.log("No eligible open jobs matched this scan.");
      } catch (error) {
        if (error instanceof SubmissionError || !watch) throw error;
        console.error("Could not scan open jobs on Arc. Retrying on the next poll.");
      }
    }
    if (remaining === 0n && !deliver) return;
    if (watch) await wait(Number(config.pollSeconds) * 1000);
  } while (watch);
}

if (import.meta.main) {
  run().catch((error) => {
    // RPC errors can include credentials embedded in the operator's endpoint URL.
    console.error(error instanceof BaseError ? "Could not complete the Arc RPC request. Check the network and escrow configuration." : error.message);
    process.exitCode = 1;
  });
}
