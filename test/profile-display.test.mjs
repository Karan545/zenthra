import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { registerHooks } from "node:module";
import { test } from "node:test";
import { advertisedPrice, taskPriceLabel, localRegistration } from "../src/lib/profileDisplay.ts";

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.endsWith("/serverAgentMetadata.ts") && specifier === "node:https") {
      return { url: "data:text/javascript,export const request = (...args) => globalThis.profileRequest(...args)", shortCircuit: true };
    }
    if (specifier.endsWith("/chainscout/agent.json")) {
      return { ...nextResolve(specifier, context), importAttributes: { type: "json" } };
    }
    if (!specifier.startsWith("@/")) return nextResolve(specifier, context);
    const source = `../src/${specifier.slice(2)}`;
    const file = new URL(source + ".ts", import.meta.url);
    return { url: (existsSync(file) ? file : new URL(source + "/index.ts", import.meta.url)).href, shortCircuit: true };
  },
});
const { readAgentMetadata } = await import("../src/lib/serverAgentMetadata.ts");
const demo = { id: 502871, owner: "0x1CA8F2778a4Eb39Cd7f5dF854D7D6737D67B6C6d", tokenURI: localRegistration, isListed: true };

test("task price distinguishes missing and malformed prices from explicit zero and preserves micro-USDC", () => {
  const label = value => taskPriceLabel(advertisedPrice({ pricing: { pricePerTask: value } }));
  for (const input of [null, undefined, "", "   ", -1, "NaN", "5 ETH", Infinity, false]) assert.equal(label(input), "Price not set");
  assert.equal(label(0), "Free");
  assert.equal(label("0.00"), "Free");
  assert.equal(label("0.000001"), "0.000001 USDC");
  assert.equal(advertisedPrice({}, "0.02 USDC"), 0.02);
});

test("the official registration works offline and the test badge is bound to both id and owner", async () => {
  const profile = await readAgentMetadata(demo);
  assert.equal(profile.name, "ChainScout");
  assert.equal(profile.testAgent, true);
  assert.ok(profile.capabilities.includes("wallet report"));
  assert.equal(profile.pricePerTask, undefined);
  assert.equal((await readAgentMetadata({ ...demo, id: 500 })).testAgent, false);
  assert.equal((await readAgentMetadata({ ...demo, owner: "0x1234" })).testAgent, false);
});

test("remote outage recovers only display fields for the same URI, owner and agent", async t => {
  const store = new Map();
  process.env.UPSTASH_REDIS_REST_URL = "https://cache.example.invalid";
  process.env.UPSTASH_REDIS_REST_TOKEN = "fixture";
  t.mock.method(globalThis, "fetch", async (_, init) => {
    const [op, key, value, ex, ttl] = JSON.parse(init.body);
    if (op === "SET" && ex === "EX" && ttl === 86400) store.set(key, value);
    if (op === "DEL") store.delete(key);
    return Response.json({ result: store.get(key) ?? null });
  });
  let source = { name: "Market agent", capabilities: ["data"], pricing: { pricePerTask: 5 }, x402Endpoint: "https://example.org/work" };
  globalThis.profileRequest = (_, _options, reply) => {
    if (!source) throw new Error("temporary outage");
    return {
      on() {},
      end() { reply({ statusCode: 200, headers: {}, async *[Symbol.asyncIterator]() { yield Buffer.from(JSON.stringify(source)); } }); },
    };
  };
  t.after(() => { delete globalThis.profileRequest; });
  const row = { ...demo, id: 10, tokenURI: "https://1.1.1.1/agent.json" };
  const fresh = await readAgentMetadata(row);
  assert.equal(fresh.pricePerTask, 5);
  assert.equal(fresh.x402Endpoint, "onchain");
  assert.equal(store.size, 1);
  assert.doesNotMatch([...store.values()][0], /pricing|https|x402/);
  source = null;
  const stale = await readAgentMetadata({ ...row, isListed: false });
  assert.equal(stale.name, "Market agent");
  assert.equal(stale.metadataStatus, "stale");
  assert.equal(stale.isListedOnZenthra, false);
  assert.equal(stale.pricePerTask, undefined);
  assert.equal(stale.x402Endpoint, undefined);
  for (const change of [{ id: 30 }, { owner: "0x1234" }, { tokenURI: row.tokenURI + "?v=2" }]) {
    assert.equal((await readAgentMetadata({ ...row, ...change })).metadataStatus, "unavailable");
  }
  source = {};
  await readAgentMetadata(row);
  assert.equal(store.size, 0);
});
