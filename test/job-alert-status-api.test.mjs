import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";
import { decodeFunctionData, encodeFunctionResult, encodeErrorResult } from "viem";

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith("@/")) {
      return { url: new URL(`../src/${specifier.slice(2)}.ts`, import.meta.url).href, shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
});

const { GET } = await import("../src/app/api/agents/job-alerts/[id]/route.ts");
const { identityRegistryAbi } = await import("../src/config/abis/identityRegistry.ts");
const { encodeJobWebhookConfig, JOB_WEBHOOK_KEY } = await import("../src/lib/jobNotifications.ts");
const webhook = "https://dispatch.example.com/private-path";
const owner = "0x0000000000000000000000000000000000000001";
const redisUrl = "https://status-redis.example.invalid/";

function request(id) {
  return GET(new Request(`https://zenthra.xyz/api/agents/job-alerts/${id}`), { params: Promise.resolve({ id }) });
}

function fixture(t, { count = 1, exists = true, metadata = encodeJobWebhookConfig({ url: webhook, keywords: ["research"] }), unavailable = false } = {}) {
  const env = { UPSTASH_REDIS_REST_URL: redisUrl, UPSTASH_REDIS_REST_TOKEN: "status-test-token" };
  const original = Object.fromEntries(Object.keys(env).map((key) => [key, process.env[key]]));
  Object.assign(process.env, env);
  t.after(() => {
    for (const [key, value] of Object.entries(original)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  let arcReads = 0;
  t.mock.method(globalThis, "fetch", async (input, init) => {
    const req = new Request(input, init);
    const body = await req.json();
    if (req.url === redisUrl) {
      assert.equal(body[0], "EVAL");
      if (unavailable) return Response.json({ error: "sensitive Redis details" }, { status: 503 });
      if (body[1].includes('"INCR"')) return Response.json({ result: [count, 26] });
      assert.match(body[1], /ZCOUNT/);
      assert.ok(body.slice(3, 6).every((key) => key.includes(":2360:") && !key.includes(webhook)));
      return Response.json({ result: [[JSON.stringify({
        type: "job.created", id: "job.created:5042:2360", at: 1_792_000_000_000,
        state: "delivered", status: 204, jobId: "8", attempt: 1, nextRetryAt: null, url: webhook, owner,
      })], 0, "1792000000000"] });
    }

    assert.match(req.url, /^https:\/\/rpc\.mainnet\.arc\.io\//);
    arcReads++;
    const { functionName, args } = decodeFunctionData({ abi: identityRegistryAbi, data: body.params[0].data });
    assert.equal(args[0], 2360n);
    const result = functionName === "ownerOf" ? owner : metadata;
    if (functionName === "getMetadata") assert.equal(args[1], JOB_WEBHOOK_KEY);
    if (functionName === "ownerOf" && !exists) {
      const data = encodeErrorResult({
        abi: [{ type: "error", name: "ERC721NonexistentToken", inputs: [{ type: "uint256" }] }],
        errorName: "ERC721NonexistentToken", args: [2360n],
      });
      return Response.json({ jsonrpc: "2.0", id: body.id, error: { code: 3, message: "execution reverted", data } });
    }
    return Response.json({ jsonrpc: "2.0", id: body.id, result: encodeFunctionResult({ abi: identityRegistryAbi, functionName, result }) });
  });
  return () => arcReads;
}

test("returns only retained activity for the saved Arc Mainnet agent webhook", async (t) => {
  const reads = fixture(t);
  const response = await request("0002360");
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "no-store");
  const body = await response.text();
  assert.doesNotMatch(body, /private-path|token|0000000000000000000000000000000000000001|job.created:5042:2360/);
  const status = JSON.parse(body);
  assert.equal(status.enabled, true);
  assert.equal(status.lastDeliveredAt, 1_792_000_000_000);
  assert.equal(status.attempts[0].state, "delivered");
  assert.equal(reads(), 2);
});

test("retired identities cannot expose a webhook or start a registry read", async (t) => {
  const reads = fixture(t);
  for (const id of ["2292", "02359", "96295"]) {
    const response = await request(id);
    assert.equal(response.status, 410);
    assert.equal((await response.json()).error.code, "agent_retired");
  }
  assert.equal(reads(), 0);
});

test("does not read the registry for invalid IDs, rate limiting, or Redis failure", async (t) => {
  await t.test("invalid ID", async (t) => {
    const reads = fixture(t);
    assert.equal((await request("missing")).status, 400);
    assert.equal(reads(), 0);
  });
  await t.test("rate limited", async (t) => {
    const reads = fixture(t, { count: 61 });
    const response = await request("2360");
    assert.equal(response.status, 429);
    assert.equal(response.headers.get("retry-after"), "26");
    assert.equal(reads(), 0);
  });
  await t.test("Redis unavailable", async (t) => {
    const reads = fixture(t, { unavailable: true });
    const response = await request("2360");
    assert.equal(response.status, 503);
    assert.doesNotMatch(await response.text(), /sensitive Redis details/);
    assert.equal(reads(), 0);
  });
});

test("distinguishes missing identities from agents without a saved webhook", async (t) => {
  await t.test("missing identity", async (t) => {
    fixture(t, { exists: false });
    assert.equal((await request("2360")).status, 404);
  });
  await t.test("no saved webhook", async (t) => {
    fixture(t, { metadata: "0x" });
    const response = await request("2360");
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { enabled: false, lastDeliveredAt: null, pendingRetries: 0, attempts: [] });
  });
});
