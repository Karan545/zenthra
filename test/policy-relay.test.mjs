import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { keccak256, stringToHex } from "viem";
import { readRelayConfig, RelayStore, scanRange } from "../scripts/relay-policy-bids.mjs";
import { tryBid } from "../src/lib/policyBidRelay.mjs";

const relayer = "0x0000000000000000000000000000000000000001";
const other = "0x0000000000000000000000000000000000000002";
const base = {
  ZENTHRA_V2_ESCROW: "0x0000000000000000000000000000000000000003",
  ZENTHRA_V2_RUNTIME_HASH: "0x" + "11".repeat(32),
  ZENTHRA_V2_DEPLOY_BLOCK: "150", ZENTHRA_POLICY_RELAYER_ADDRESS: relayer, ZENTHRA_RELAY_FEE_USDC: "0.002",
};
const config = readRelayConfig(base, false);
const tag = keccak256(stringToHex("wallet report"));

test("only active, currently listed identities proceed to bid simulation", async () => {
  let wallet = other;
  let listed = "0x";
  const simulated = [];
  const client = {
    async readContract({ functionName, args }) {
      if (functionName === "ownerOf") return wallet;
      assert.equal(functionName, "getMetadata");
      assert.equal(args[1], "zenthra.listed");
      return listed;
    },
    async simulateContract({ args }) { simulated.push(args); },
  };
  const attempt = agentId => tryBid(client, config, {}, null, 1n, agentId, 1n);
  await attempt(12001n);
  listed = "0x00";
  await attempt(12001n);
  listed = "0x01";
  await attempt(2359n);
  wallet = "0x36c86790f33ceab88a1349ba6ac45538a3308a9f";
  await attempt(12001n);
  wallet = other;
  await attempt(12001n);
  assert.deepEqual(simulated, [[1n, 12001n, 1n]]);
  client.readContract = async () => { throw Error("registry unavailable"); };
  await assert.rejects(() => attempt(12001n), /registry unavailable/);
  assert.equal(simulated.length, 1);
});

test("rejects the live V1 escrow and missing broadcast budgets or durable state", () => {
  assert.throws(() => readRelayConfig({ ...base, ZENTHRA_V2_ESCROW: "0x779d75E346A86522A8983d20294Cd7aaf4170060" }, false));
  assert.throws(() => readRelayConfig(base, true));
  assert.throws(() => readRelayConfig({ ...base, ZENTHRA_RELAY_DB: "state.db", ZENTHRA_RELAY_TX_GAS_USDC: "0.01" }, true));
});

function event(eventName, blockNumber, logIndex, args) { return { eventName, blockNumber, logIndex, args }; }
function policy(block, index, agentId, revision, relay = relayer, feePerBid = config.fee) {
  return event("AutoBidPolicySet", block, index, { agentId, revision, relayer: relay, skillHash: tag, feePerBid });
}
const job = (block, index, jobId) => event("JobCreated", block, index, { jobId });

test("matches confirmed posts after opt-in, follows policy changes, and resumes a partially handled block", async () => {
  const store = new RelayStore(config);
  const logs = [
    job(150n, 0, 1n), policy(150n, 1, 2359n, 1n), policy(150n, 2, 42n, 1n, other),
    policy(150n, 3, 105n, 1n, relayer, 0n), job(150n, 4, 2n), job(151n, 0, 3n),
    policy(151n, 1, 2359n, 2n, other), job(151n, 2, 4n), policy(151n, 3, 2359n, 3n),
    event("AutoBidPolicyRevoked", 151n, 4, { agentId: 2359n, revision: 4n }), job(151n, 5, 5n),
    policy(152n, 0, 2359n, 5n), job(152n, 1, 6n),
  ];
  const calls = [];
  const client = {
    async getBlockNumber() { return 153n; },
    async getLogs({ fromBlock, toBlock }) {
      assert.equal(toBlock, 151n);
      return logs.filter(log => log.blockNumber >= fromBlock && log.blockNumber <= toBlock).reverse();
    },
    async readContract({ args: [id] }) {
      return { status: 0, bidCount: 0n, skills: id === 3n ? ["unrelated"] : ["wallet report", "wallet report"] };
    },
  };
  try {
    await assert.rejects(() => scanRange(client, config, store, async () => { throw Error("RPC unavailable"); }));
    assert.deepEqual(store.cursor(config.start), { block: 150n, index: 3 });
    const send = (...args) => calls.push(args);
    assert.equal(await scanRange(client, config, store, send), false);
    assert.deepEqual(calls, [[2n, "2359", "1"]]);
    assert.equal(await scanRange(client, config, store, send), false);
    assert.equal(calls.length, 1);
    assert.deepEqual(store.matching(["wallet report"], config.fee), []);
  } finally { store.close(); }
});

test("the signed transaction journal and budget survive restart, and concurrent instances stay out", () => {
  const dir = mkdtempSync(join(tmpdir(), "zenthra-policy-test-"));
  const persistent = { ...config, dbFile: join(dir, "state.sqlite") };
  let store;
  try {
    store = new RelayStore(persistent);
    assert.throws(() => new RelayStore(persistent));
    assert.equal(store.reserve("0x1111", 8n, 10n, "2026-11-25"), true);
    store.close(); store = new RelayStore(persistent);
    assert.equal(store.get("pending"), "0x1111");
    assert.throws(() => store.reserve("0x2222", 1n, 10n, "2026-11-25"));
    store.set("pending", "");
    assert.equal(store.reserve("0x2222", 3n, 10n, "2026-11-25"), false);
    assert.equal(store.reserve("0x2222", 3n, 10n, "2026-11-26"), true);
  } finally { store?.close(); rmSync(dir, { recursive: true, force: true }); }
});
