import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";

const relay = new URL("../src/lib/hostedPolicyRelay.mjs", import.meta.url).href;
const modules = {
  "@/lib/execution": "export const runEndpointDeliveries = async () => globalThis.scheduledTest.endpoints?.() ?? {state:'disabled'};",
  "@/lib/chainscout/delivery.mjs": "export const runChainScoutDelivery = async () => globalThis.scheduledTest.delivery?.() ?? {state:'disabled'};",
  "@/lib/cronAuth": "export const authorizeDirectoryCron = async () => 200;",
  "@/lib/jobWebhookDelivery": "export const getJobWebhookPublicKey = () => ({});",
  "@/lib/jobNotificationIndex": "export const runJobNotificationIndex = () => globalThis.scheduledTest.index();",
  "@/lib/hostedPolicyRelay.mjs": `export { HostedRelayError } from ${JSON.stringify(relay)};
    export const hostedRelayEnabled = () => true;
    export const runHostedPolicyRelay = () => globalThis.scheduledTest.bid();`,
};
registerHooks({ resolve(specifier, context, nextResolve) {
  if (Object.hasOwn(modules, specifier)) {
    return { url: "data:text/javascript," + encodeURIComponent(modules[specifier]), shortCircuit: true };
  }
  return nextResolve(specifier, context);
} });

const { GET } = await import("../src/app/api/cron/job-notifications/route.ts");
const { HostedRelayError } = await import(relay);
const run = () => GET(new Request("https://zenthra.xyz/api/cron/job-notifications"));

test("an execution queue failure cannot stop bidding, alerts or ChainScout or disclose endpoint URLs", async t => {
  t.after(() => { delete globalThis.scheduledTest; });
  globalThis.scheduledTest = {
    index: async () => ({ indexed: true }), bid: async () => ({ enabled: true }),
    delivery: async () => ({ state: "confirmed" }), endpoints: async () => { throw Error("private endpoint"); },
  };
  const response = await run();
  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), { indexed: true, bidding: { enabled: true }, delivery: { state: "confirmed" },
    execution: { state: "temporarily-unavailable" } });
});

test("a notification failure still lets automatic bidding finish", async t => {
  t.after(() => { delete globalThis.scheduledTest; });
  globalThis.scheduledTest = {
    index: async () => { throw Error("private notification detail"); },
    bid: async () => ({ enabled: true, busy: false, caughtUp: true }),
  };
  const response = await run();
  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), { indexingFailed: true, bidding: { enabled: true, busy: false, caughtUp: true } });
});

test("a bidding failure preserves the index result and omits provider messages", async t => {
  t.after(() => { delete globalThis.scheduledTest; });
  globalThis.scheduledTest = {
    index: async () => ({ indexedThrough: "123" }),
    bid: async () => { throw new HostedRelayError("scan_jobs", Object.assign(Error("private provider detail"), { status: 429 })); },
  };
  const response = await run();
  assert.equal(response.status, 503);
  const result = await response.json();
  assert.equal(result.indexedThrough, "123");
  assert.equal(result.bidding.stage, "scan_jobs");
  assert.equal(result.bidding.providerCode, 429);
  assert.doesNotMatch(JSON.stringify(result), /private provider detail/);
});
