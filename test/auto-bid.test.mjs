import assert from "node:assert/strict";
import test from "node:test";
import { decodeFunctionData, keccak256, parseTransaction, TransactionReceiptNotFoundError } from "viem";
import { receiptFor, registrationMessage, unlockKey, receiptPattern } from "../public/zenthra-delivery.mjs";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { readBidConfig, requestDeliverable, runScheduledBidWorker, scanOpenJobs, scanSelectedJobs } from "../scripts/auto-bid.mjs";
import { zenthraJobEscrowAbi } from "../src/config/abis/zenthraJobEscrow.ts";

const escrow = "0x779d75E346A86522A8983d20294Cd7aaf4170060";
const bidder = "0x0000000000000000000000000000000000000001";
const poster = "0x0000000000000000000000000000000000000002";
const config = readBidConfig({
  NEXT_PUBLIC_ZENTHRA_JOB_ESCROW_ADDRESS: escrow,
  ZENTHRA_BID_AGENT_ID: "2360",
  ZENTHRA_BID_USDC: "1.5",
  ZENTHRA_BID_KEYWORDS: "wallet report",
  ZENTHRA_BID_REQUIRE_SINGLE_ADDRESS: "true",
}, false);
const block = { number: 20n, timestamp: 100n };
const open = {
  title: "Wallet report",
  description: `Summarize activity for ${poster}`,
  skills: [],
  status: 0,
  poster,
  budget: 1_500_000n,
  bidCount: 0n,
  deadline: 0n,
};

test("the worker prepares a matching bid and skips expired, unrelated, and previously bid jobs", async () => {
  const rows = [open, { ...open, deadline: 100n }, { ...open, title: "Write a landing page" }, { ...open, bidCount: 1n }];
  const client = {
    getBlock: async () => block,
    readContract: async ({ functionName, args }) => {
      switch (functionName) {
        case "openJobCount": return BigInt(rows.length);
        case "getOpenJobIds": return [1n, 2n, 3n, 4n];
        case "getJob": return rows[Number(args[0]) - 1];
        case "getBids": return [{ agentId: 2360n }];
        default: assert.fail(`Unexpected read ${functionName}`);
      }
    },
    simulateContract: async ({ args }) => { assert.deepEqual(args.slice(0, 3), [1n, 2360n, 1_500_000n]); },
  };
  const eligible = [];

  await scanOpenJobs({ client, config, bidder, onMatch: async (id) => { eligible.push(id); return true; } });

  assert.deepEqual(eligible, [1n]);
});

test("the worker calls fulfillment only for its selected, unexpired job and uses a stable idempotency key", async () => {
  const assigned = { ...open, status: 1, agentId: 2360n, agent: bidder, agreedAmount: 1_500_000n };
  const jobs = [assigned, { ...assigned, agent: poster }, assigned, { ...assigned, status: 2 }];
  const client = {
    getBlock: async () => block,
    readContract: async ({ functionName, args }) => {
      switch (functionName) {
        case "walletJobCount": return BigInt(jobs.length);
        case "getWalletJobIds": return [1n, 2n, 3n, 4n];
        case "getJob": return jobs[Number(args[0]) - 1];
        case "getJobTiming": return [args[0] === 3n ? 100n : 200n, 0n];
        default: assert.fail(`Unexpected read ${functionName}`);
      }
    },
  };
  const submitted = [];
  const delivery = { url: new URL("https://agent.example/jobs"), token: "fixture", timeoutMs: 500 };

  await scanSelectedJobs({ client, config, bidder, onSelected: async (job) => {
    const deliverable = await requestDeliverable(config, delivery, job, async (_url, request) => {
      assert.equal(request.headers["Idempotency-Key"], `zenthra:5042:${escrow.toLowerCase()}:1`);
      assert.equal(request.headers.Authorization, "Bearer fixture");
      assert.equal(request.redirect, "error");
      const body = JSON.parse(request.body);
      assert.equal(body.selectedWallet, bidder);
      assert.equal(body.agreedAmountUsdc, "1.5");
      return Response.json({ deliverable: "Finished report" });
    });
    submitted.push([job.jobId, deliverable]);
  } });

  assert.deepEqual(submitted, [[1n, "Finished report"]]);
});

function scheduledFixture() {
  const key = `0x${"01".padStart(64, "0")}`;
  const { address } = privateKeyToAccount(key);
  const env = {
    NEXT_PUBLIC_ZENTHRA_JOB_ESCROW_ADDRESS: escrow,
    ZENTHRA_BID_AGENT_ID: "2360",
    ZENTHRA_BID_USDC: "1.5",
    ZENTHRA_BID_MAX_GAS_USDC: "0.001",
    ZENTHRA_BID_PRIVATE_KEY: key,
    ZENTHRA_BID_KEYWORDS: "wallet report",
    ZENTHRA_DELIVERY_URL: "https://agent.example/jobs",
  };
  const values = new Map();
  const receipts = new Map();
  const markedHash = () => Array.from(values.entries()).find(([name]) => name.endsWith(":pending"))?.[1];
  const lastCursor = () => Array.from(values.entries()).find(([name]) => name.endsWith(":cursor:2360"))?.[1];
  const redis = async ([command, keyOrScript, valueOrKeys, key, ...args]) => {
    if (command === "SET") {
      if (values.has(keyOrScript)) return null;
      values.set(keyOrScript, valueOrKeys);
      return "OK";
    }
    if (command === "GET") return values.get(keyOrScript) ?? null;
    assert.equal(command, "EVAL");
    if (valueOrKeys === 1) {
      assert.match(keyOrScript, /redis\.call\("DEL"/);
      return values.get(key) === args[0] && values.delete(key) ? 1 : 0;
    }
    if (valueOrKeys === 3) {
      const [pendingKey, usageKey, lease, hash, limit] = args;
      if (values.get(key) !== lease || values.has(pendingKey)) return 0;
      const used = Number(values.get(usageKey) ?? 0);
      if (used >= limit) return 2;
      values.set(usageKey, String(used + 1));
      values.set(pendingKey, hash);
      return 1;
    }
    const [stateKey, lease, payload] = args;
    if (values.get(key) !== lease || (stateKey.endsWith(":pending") && values.has(stateKey))) return 0;
    values.set(stateKey, payload);
    return 1;
  };
  const client = {
    getChainId: async () => 5042,
    getBytecode: async () => "0x6000",
    getBlock: async () => block,
    readContract: async ({ functionName, args }) => {
      switch (functionName) {
        case "identityRegistry": return "0x8004A169FB4a3325136EB29fA0ceB6D2e539a432";
        case "usdc": return "0x3600000000000000000000000000000000000000";
        case "walletJobCount": return 0n;
        case "ownerOf": return address;
        case "openJobCount": return 2n;
        case "getOpenJobIds": return [11n, 12n].slice(Number(args[0]));
        case "getJob": return open;
        default: assert.fail(`Unexpected read ${functionName}`);
      }
    },
    getTransactionReceipt: async ({ hash }) => {
      if (!receipts.has(hash)) throw new TransactionReceiptNotFoundError({ hash });
      return receipts.get(hash);
    },
    simulateContract: async () => {},
    getTransactionCount: async () => receipts.size,
    estimateContractGas: async () => 30_000n,
    estimateFeesPerGas: async () => ({ maxFeePerGas: 10n, maxPriorityFeePerGas: 1n }),
  };

  return { env, values, receipts, markedHash, lastCursor, redis, client };
}

test("a scheduled broadcast journals the hash first and resumes with the saved cursor after receipt recovery", async () => {
  const { env, receipts, markedHash, lastCursor, redis, client } = scheduledFixture();
  const sent = [];
  const params = { env, redis, publicClient: client, walletClient: {
    sendRawTransaction: async ({ serializedTransaction }) => {
      const hash = keccak256(serializedTransaction);
      assert.equal(markedHash(), hash);
      sent.push(hash);
      if (sent.length === 1) throw new Error("RPC timeout after send");
      return hash;
    },
  } };

  assert.deepEqual(await runScheduledBidWorker(params), { status: "paused", reason: "uncertain-broadcast", broadcasts: 0 });
  assert.deepEqual(JSON.parse(lastCursor()), { open: "1" });
  assert.equal(markedHash(), sent[0]);
  assert.deepEqual(await runScheduledBidWorker(params), { status: "paused", reason: "pending-receipt", broadcasts: 0 });
  assert.equal(sent.length, 1);

  receipts.set(sent[0], { status: "success" });
  assert.deepEqual(await runScheduledBidWorker(params), { status: "ran", broadcasts: 1 });
  assert.notEqual(sent[1], sent[0]);
  assert.deepEqual(JSON.parse(lastCursor()), { open: "0" });
  assert.equal(markedHash(), sent[1]);
});

test("a scheduled run with a busy lease or an expired deadline cannot broadcast", async () => {
  const { env } = scheduledFixture();
  const params = { env, redis: async ([command]) => {
    assert.equal(command, "SET");
    return null;
  }, publicClient: {}, walletClient: {} };

  assert.deepEqual(await runScheduledBidWorker(params), { status: "busy", broadcasts: 0 });
  await assert.rejects(runScheduledBidWorker({ ...params, signal: AbortSignal.abort() }), { name: "AbortError" });
});

test("a failed journal write prevents a scheduled transaction from reaching the wallet transport", async () => {
  const { env, redis, client, markedHash } = scheduledFixture();
  await assert.rejects(runScheduledBidWorker({
    env,
    redis: async (command) => {
      if (command[0] === "EVAL" && command[4]?.endsWith(":pending")) throw new Error("Redis unavailable");
      return redis(command);
    },
    publicClient: client,
    walletClient: { sendRawTransaction: async () => { assert.fail("Broadcast without a journal"); } },
  }), /Redis unavailable/);
  assert.equal(markedHash(), undefined);
});

test("the scheduled bid limit survives invocations, resets at UTC midnight, and leaves deliveries available", async (t) => {
  const { env, values, receipts, redis, client, markedHash } = scheduledFixture();
  env.ZENTHRA_BID_MAX_PER_DAY = "1";
  let now = Date.UTC(2026, 10, 23, 23, 59);
  t.mock.method(Date, "now", () => now);
  const customer = privateKeyToAccount(generatePrivateKey());
  const { key } = await unlockKey(customer.address, message => customer.signMessage({ message }));
  const record = { key, signature: await customer.signMessage({ message: registrationMessage(customer.address, key) }) };
  t.mock.method(globalThis, "fetch", async (url, options) => {
    if (url !== "https://zenthra.xyz/api/delivery") return Response.json({ deliverable: "Finished report" });
    const body = JSON.parse(options.body);
    assert.doesNotMatch(options.body, /Finished report/);
    if (body.action === "key") return Response.json({ record });
    assert.equal(body.action, "upload");
    return Response.json({ receipt: receiptFor({ escrow, id: 11n, poster: customer.address,
      agent: bidderAddress, agentId: 2360n }, body.envelope) });
  });
  const actions = [];
  const params = { env, redis, publicClient: client, walletClient: {
    sendRawTransaction: async ({ serializedTransaction }) => {
      const hash = keccak256(serializedTransaction);
      const { data } = parseTransaction(serializedTransaction);
      const { functionName, args } = decodeFunctionData({ abi: zenthraJobEscrowAbi, data });
      if (functionName === "submitWork") assert.match(args[1], receiptPattern);
      actions.push(functionName);
      assert.equal(markedHash(), hash);
      receipts.set(hash, { status: "success" });
      return hash;
    },
  } };
  assert.deepEqual(await runScheduledBidWorker(params), { status: "ran", broadcasts: 1 });
  assert.deepEqual(await runScheduledBidWorker(params), { status: "ran", reason: "daily-bid-limit", broadcasts: 0 });
  assert.deepEqual(actions, ["bid"]);

  const bidderAddress = privateKeyToAccount(env.ZENTHRA_BID_PRIVATE_KEY).address;
  const read = client.readContract;
  const assignedClient = { ...client, readContract: async (request) => {
    switch (request.functionName) {
      case "walletJobCount": return 1n;
      case "getWalletJobIds": return [11n];
      case "getJob": return { ...open, poster: customer.address, status: 1, agentId: 2360n, agent: bidderAddress, agreedAmount: 1_500_000n };
      case "getJobTiming": return [200n, 0n];
      default: return read(request);
    }
  } };
  assert.deepEqual(await runScheduledBidWorker({ ...params, publicClient: assignedClient }), { status: "ran", broadcasts: 1 });
  assert.deepEqual(actions, ["bid", "submitWork"]);
  assert.deepEqual([...values].filter(([key]) => key.endsWith(":bids:2026-11-23")).map(([, count]) => count), ["1"]);

  now = Date.UTC(2026, 10, 24, 0, 0);
  assert.deepEqual(await runScheduledBidWorker(params), { status: "ran", broadcasts: 1 });
  assert.deepEqual(actions, ["bid", "submitWork", "bid"]);
  assert.deepEqual([...values].filter(([key]) => key.endsWith(":bids:2026-11-24")).map(([, count]) => count), ["1"]);
});
