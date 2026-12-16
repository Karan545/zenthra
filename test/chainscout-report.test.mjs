import assert from "node:assert/strict";
import test from "node:test";
import { deliveryController } from "../src/lib/chainscout/enrollment.mjs";
import { formatReport, reportTarget } from "../src/lib/chainscout/report.ts";

const address = "0x" + "ac".repeat(20);
const job = { title: "Wallet activity", description: address, skills: ["wallet report"] };
test("ChainScout bids for one unambiguous wallet in a supported job", () => {
  assert.equal(reportTarget(job), address);
  assert.equal(reportTarget({ ...job, title: address.toUpperCase() }), address);
  for (const change of [{ skills: ["research"] }, { skills: ["Wallet Report"] }, { description: "No address" },
    { description: "0x" + "00".repeat(20) }, { description: address + " and 0x" + "bd".repeat(20) }]) {
    assert.equal(reportTarget({ ...job, ...change }), null);
  }
});
test("reports distinguish zero activity, unavailable data and incomplete coverage", () => {
  const scan = { address, scannedAt: "2026-12-11T10:00Z", flags: [], oldest: null, dexVolumeUsd: null, chains: [] };
  assert.equal(formatReport(scan), null);
  const unavailable = { label: "Ethereum", nativeBalance: null, outgoing: null, transactions: null, firstSeen: null, securityChecked: true };
  assert.equal(formatReport({ ...scan, chains: [unavailable] }), null);
  const report = formatReport({ ...scan, chains: [unavailable, { ...unavailable, label: "Base", transactions: 0, securityChecked: false }] });
  assert.ok(report.includes("Base 0")); assert.ok(report.includes("unavailable")); assert.ok(report.includes("1/2 chains checked"));
  assert.ok(Buffer.byteLength(report) <= 1200);
});
test("deployment without a fresh authorized controller cannot activate reports", () => {
  assert.equal(deliveryController({}), null);
  assert.equal(deliveryController({ CHAINSCOUT_DELIVERY_CONTROLLER: address }), null);
  assert.equal(deliveryController({ CHAINSCOUT_DELIVERY_MODE: "hosted", CHAINSCOUT_DELIVERY_CONTROLLER: "0x36c86790f33ceab88a1349ba6ac45538a3308a9f" }), null);
});
