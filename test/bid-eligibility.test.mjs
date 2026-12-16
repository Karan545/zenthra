import assert from "node:assert/strict";
import test from "node:test";
import { availableOffers, bidPolicyState, jobSkills, matchOffers, usableSkill } from "../src/lib/bidEligibility.ts";
import { readBidConfig } from "../scripts/auto-bid.mjs";
import { escrowV2, prepareAssignment } from "../public/zenthra-agent.mjs";
import { reportTarget } from "../src/lib/chainscout/report.ts";

const service = { relay: "0x00000000000000000000000000000000000000ab", fee: 10n };
const terms = { relayer: service.relay, feePerBid: service.fee, dailyBidCap: 3, dailyFeeCap: 25n,
  skill: "translation", quote: 2500000n, validUntil: 200000n };
const owner = "0x00000000000000000000000000000000000000cd";
const generic = { agentId: "12001", owner, skill: "translation", quoteUsdc: "2.500001", validUntil: "90000", requiresAddress: false };
const report = { ...generic, agentId: "12002", skill: "wallet report", quoteUsdc: "0.02", requiresAddress: true };

test("new, exhausted, renewed and sponsored rules follow escrow accounting at UTC rollover", () => {
  const state = (usage, credit = 10n, diff = {}, time = 86400n) => bidPolicyState({ ...terms, ...diff }, credit, usage, service, time);
  assert.equal(state([1n, 1, 10n]), "ready");
  assert.equal(state([1n, 2, 20n]), "limit");
  assert.equal(state([1n, 3, 0n]), "limit");
  assert.equal(state([0n, 3, 25n]), "ready");
  assert.equal(state([0n, 0, 0n], 9n), "credit");
  assert.equal(state([0n, 0, 0n], 10n, { validUntil: 86400n }), "expired");
  assert.equal(state([0n, 0, 0n], 10n, { feePerBid: 1n }), "changed");
  assert.equal(state([0n, 0, 0n], 10n, { relayer: owner }), "changed");
  assert.equal(bidPolicyState({ ...terms, feePerBid: 0n }, 0n, [1n, 0, 0n], { ...service, fee: 0n }, 86400n), "ready");
});

test("previews exclude stale results, the posting wallet, the relay and expired offers", () => {
  const snapshot = { offers: [generic], relay: service.relay, checkedAt: 89950 };
  assert.deepEqual(availableOffers(snapshot, owner.toUpperCase(), 89951), []);
  assert.deepEqual(availableOffers(snapshot, service.relay, 89951), []);
  assert.deepEqual(availableOffers(snapshot, "other", 90000), []);
  assert.deepEqual(availableOffers({ ...snapshot, checkedAt: 89000 }, "other", 89951), []);
  assert.deepEqual(availableOffers(snapshot, "other", 89951), [generic]);
});

test("a generic agent can quote any skill without ChainScout input rules, with exact six-decimal prices", () => {
  const tags = jobSkills(" translation, wallet report, translation , ");
  assert.deepEqual(tags, ["translation", "wallet report"]);
  assert.equal(usableSkill("writer, researcher"), false);
  assert.equal(usableSkill("€".repeat(17)), false);
  assert.equal(usableSkill("C++"), true);
  const match = (budget, title = "") => matchOffers([generic, report], tags, budget, title, "");
  assert.equal(match(2500000n).minimum, "2.500001");
  assert.deepEqual(match(2500000n).matches, []);
  assert.deepEqual(match(2500001n).matches, [generic]);
  assert.deepEqual(match(2500001n, owner).matches, [generic, report]);
  assert.deepEqual(match(2500001n, owner + " " + service.relay).matches, [generic]);
  assert.deepEqual(matchOffers([generic], ["Translation"], 3000000n, "", "").matches, []);
  assert.deepEqual(matchOffers([{ ...generic, skill: report.skill }], [report.skill], 3000000n, "", "").matches.length, 1);
  assert.equal(reportTarget({ title: owner, description: owner, skills: tags }), owner);
  assert.equal(match(2500001n, "0x" + "0".repeat(40)).missingAddress, true);
});

test("V2 delivery mode cannot place bids and fails before work on the wrong chain or bytecode", async () => {
  const mode = { ZENTHRA_WORKER_MODE: "delivery-v2", ZENTHRA_BID_AGENT_ID: "12001", ZENTHRA_BID_MAX_GAS_USDC: "0.01" };
  const config = readBidConfig(mode, true);
  assert.equal(config.escrow, escrowV2);
  assert.equal(config.maxBids, 0n);
  assert.equal(config.deliveryOnly, true);
  assert.throws(() => readBidConfig({ ...mode, ZENTHRA_WORKER_MODE: "v22" }, true));
  const client = { getChainId: async () => 5042, getBlock: async () => ({}), getBytecode: async () => "0x1234" };
  const args = { client, agentId: "12001", jobId: "4", fulfill: () => assert.fail("unexpected work"), maxGasUsdc: "0.02" };
  await assert.rejects(prepareAssignment(args), /Unexpected Arc escrow/);
  await assert.rejects(prepareAssignment({ ...args, agentId: undefined }), /decimal ID/);
  await assert.rejects(prepareAssignment({ ...args, maxGasUsdc: "0" }), /gas cap/);
});
