import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { registerHooks } from "node:module";
import { test } from "node:test";
import { encodeAbiParameters, encodeEventTopics, keccak256, stringToHex } from "viem";
import { erc20Abi } from "../src/config/abis/erc20.ts";
import { PRODUCTION_JOB_ESCROW, requireProductionEscrow } from "../src/config/productionDeployment.ts";
import { requireWalletConnectProjectId } from "../src/config/walletConnect.ts";

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (!specifier.startsWith("@/")) return nextResolve(specifier, context);
    const source = `../src/${specifier.slice(2)}`;
    const file = new URL(source + ".ts", import.meta.url);
    return { url: (existsSync(file) ? file : new URL(source + "/index.ts", import.meta.url)).href, shortCircuit: true };
  },
});

const { checkWorkPayment, workPaymentMessage, workTargetFromRegistration, parseWorkPayload } = await import("../src/lib/agentWork.ts");

test("direct work defaults to a text brief regardless of the endpoint name", () => {
  const service = { x402Endpoint: "https://agents.example/report" };
  const target = workTargetFromRegistration(service);
  assert.equal(target.scanAddress, false);
  assert.deepEqual(parseWorkPayload(target.scanAddress, { message: "Translate Hello" }), { message: "Translate Hello" });
  assert.equal(workTargetFromRegistration({ ...service, zenthraWorkInput: "address" }).scanAddress, true);
  assert.equal(workTargetFromRegistration({ ...service, zenthraWorkInput: "unsupported" }), null);
});
const { usdcAddress } = await import("../src/config/contracts.ts");
const payer = "0x0000000000000000000000000000000000000001";
const owner = "0x0000000000000000000000000000000000000002";
const outsider = "0x0000000000000000000000000000000000000003";
const hash = "0x" + "4a".repeat(32);
const quote = 1_500_001n;
const nativeValue = quote * 1_000_000_000_000n;
const transaction = { from: payer, to: owner, value: nativeValue };
const receipt = { from: payer, status: "success", logs: [] };

function transfer(from, to, value, token = usdcAddress) {
  return {
    address: token,
    topics: encodeEventTopics({ abi: erc20Abi, eventName: "Transfer", args: { from, to } }),
    data: encodeAbiParameters([{ type: "uint256" }], [value]),
  };
}

test("native work payments use 18 decimals and must reach the quoted owner", () => {
  assert.equal(checkWorkPayment(receipt, transaction, payer, owner, quote), "paid");
  assert.equal(checkWorkPayment(receipt, { ...transaction, value: nativeValue - 1n }, payer, owner, quote), "invalid");
  assert.equal(checkWorkPayment(receipt, { ...transaction, to: outsider }, payer, owner, quote), "invalid");
});

test("only the official USDC transfer from the transaction sender qualifies", () => {
  const sent = { from: payer, to: usdcAddress, value: 0n };
  const withLog = (log) => ({ ...receipt, logs: [log] });
  assert.equal(checkWorkPayment(withLog(transfer(payer, owner, quote)), sent, payer, owner, quote), "paid");
  assert.equal(checkWorkPayment(withLog(transfer(payer, owner, quote, outsider)), sent, payer, owner, quote), "invalid");
  assert.equal(checkWorkPayment(withLog(transfer(outsider, owner, quote)), sent, payer, owner, quote), "payer_mismatch");
  assert.equal(checkWorkPayment(withLog(transfer(payer, owner, quote - 1n)), sent, payer, owner, quote), "invalid");
  assert.equal(checkWorkPayment({ ...receipt, from: outsider }, sent, payer, owner, quote), "payer_mismatch");
  assert.equal(checkWorkPayment({ ...receipt, status: "reverted" }, transaction, payer, owner, quote), "invalid");
});

test("payer authorization binds chain, agent, payment, sender, and work input", () => {
  const payload = { message: "Wallet activity summary" };
  const workHash = keccak256(stringToHex(JSON.stringify(["message", payload.message])));
  const expected = [
    "Zenthra work authorization v1 (zenthra.xyz)",
    "Chain ID: 5042",
    "Agent ID: 2359",
    "Payment transaction: " + hash,
    "Payer: " + payer,
    "Work hash: " + workHash,
  ].join("\n");
  assert.equal(workPaymentMessage(2359, hash, payer, payload), expected);
  assert.notEqual(workPaymentMessage(2358, hash, payer, payload), expected);
  assert.notEqual(workPaymentMessage(2359, hash, payer, { message: "Other work" }), expected);
});

test("build configuration rejects missing and placeholder wallet IDs and the wrong release escrow", () => {
  assert.throws(() => requireWalletConnectProjectId(undefined), /NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID/);
  assert.throws(() => requireWalletConnectProjectId("zenthra-dev-placeholder"), /NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID/);
  assert.throws(() => requireWalletConnectProjectId("0".repeat(32)), /NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID/);
  assert.equal(requireWalletConnectProjectId("a".repeat(32)), "a".repeat(32));
  assert.throws(() => requireProductionEscrow(owner), /NEXT_PUBLIC_ZENTHRA_JOB_ESCROW_ADDRESS/);
  assert.doesNotThrow(() => requireProductionEscrow(PRODUCTION_JOB_ESCROW.toLowerCase()));
});
