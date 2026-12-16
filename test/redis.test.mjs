import { strict as assert } from "node:assert";
import { createHash, createHmac } from "node:crypto";
import { existsSync } from "node:fs";
import { registerHooks } from "node:module";
import { test } from "node:test";
import { encodeAbiParameters, encodeEventTopics, toHex } from "viem";
import { isRedisConfigured, redisCommand } from "../src/lib/redis.ts";

registerHooks({
  resolve(specifier, context, resolve) {
    if (specifier.startsWith("@/")) {
      const path = `../src/${specifier.slice(2)}`;
      const source = new URL(path + ".ts", import.meta.url);
      const resolved = existsSync(source) ? source : new URL(path + "/index.ts", import.meta.url);
      return { url: resolved.href, shortCircuit: true };
    }
    return resolve(specifier, context);
  },
});
const { consumeRateLimit } = await import("../src/lib/rateLimit.ts");
const { indexDirectory, readIndexedDirectoryIds, recordIndexedDirectoryListing } =
  await import("../src/lib/directoryIndex.ts");
const { GET: cron } = await import("../src/app/api/cron/directory/route.ts");
const { identityRegistryAbi } = await import("../src/config/abis/identityRegistry.ts");

const envNames = [
  "UPSTASH_REDIS_REST_URL",
  "UPSTASH_REDIS_REST_TOKEN",
  "KV_REST_API_URL",
  "KV_REST_API_TOKEN",
  "NODE_ENV",
  "VERCEL",
  "ARC_HISTORY_RPC_URL",
  "CRON_SECRET",
  "QSTASH_CURRENT_SIGNING_KEY",
  "QSTASH_NEXT_SIGNING_KEY",
];

function configure(t, env) {
  const original = Object.fromEntries(envNames.map((name) => [name, process.env[name]]));
  function set(values) {
    for (const name of envNames) {
      if (values[name] === undefined) delete process.env[name];
      else process.env[name] = values[name];
    }
  }
  set(env);
  t.after(() => set(original));
}

const fixture = {
  UPSTASH_REDIS_REST_URL: "https://redis.example.invalid",
  UPSTASH_REDIS_REST_TOKEN: "unit-fixture-token",
  NODE_ENV: "production",
  VERCEL: "1",
};

test("uses a complete KV alias pair instead of mixing credentials", async (t) => {
  configure(t, {
    UPSTASH_REDIS_REST_URL: "https://unconfigured.example.invalid",
    KV_REST_API_URL: "https://kv.example.invalid",
    KV_REST_API_TOKEN: "kv-fixture-token",
  });
  t.mock.method(globalThis, "fetch", async (url, request) => {
    assert.equal(url, "https://kv.example.invalid/");
    assert.equal(request.headers.authorization, "Bearer kv-fixture-token");
    assert.equal(request.redirect, "error");
    assert.deepEqual(JSON.parse(request.body), ["GET", "test-key"]);
    return Response.json({ result: null });
  });
  assert.equal(isRedisConfigured(), true);
  assert.equal(await redisCommand(["GET", "test-key"]), null);
});

test("does not expose a Redis provider error", async (t) => {
  configure(t, fixture);
  t.mock.method(globalThis, "fetch", async () =>
    Response.json({ error: "provider details or credentials" }, { status: 401 }));
  await assert.rejects(redisCommand(["GET", "test-key"]), /^Error: The Redis command could not be completed\.$/);
});

test("missing Redis fails closed for production rate limiting", async (t) => {
  configure(t, { NODE_ENV: "production" });
  const request = new Request("https://zenthra.example.invalid");
  assert.equal(isRedisConfigured(), false);
  await assert.rejects(consumeRateLimit(request, { namespace: "test", limit: 2, windowSeconds: 60 }), /required/);
});

test("rate limiting uses one atomic operation and reports its remaining window", async (t) => {
  configure(t, fixture);
  const calls = [];
  t.mock.method(globalThis, "fetch", async (_url, request) => {
    const command = JSON.parse(request.body);
    assert.equal(command[0], "EVAL");
    assert.match(command[1], /redis.call\("INCR", KEYS\[1\]\)/);
    assert.match(command[1], /redis.call\("EXPIRE", KEYS\[1\], ARGV\[1\]\)/);
    assert.equal(command[2], 1);
    assert.match(command[3], /^zenthra:rate:v1:agent-work:[a-f0-9]{64}$/);
    assert.equal(command[4], 60);
    calls.push(command[3]);
    return Response.json({ result: [calls.length, 42] });
  });
  const request = new Request("https://zenthra.example.invalid", {
    headers: { "x-vercel-forwarded-for": "203.0.113.42" },
  });
  const options = { namespace: "agent-work", limit: 1, windowSeconds: 60 };
  assert.deepEqual(await consumeRateLimit(request, options), {
    allowed: true, limit: 1, remaining: 0, retryAfter: 42,
  });
  assert.deepEqual(await consumeRateLimit(request, options), {
    allowed: false, limit: 1, remaining: 0, retryAfter: 42,
  });
  assert.equal(calls.length, 2);
  assert.equal(calls[0], calls[1]);
});

test("a failed Arc range caps the cursor at the last contiguous successful block", async (t) => {
  configure(t, { ...fixture, ARC_HISTORY_RPC_URL: "https://arc.example.invalid" });
  const anchor = 32379645;
  const starts = [];
  let commit;
  const log = {
    address: "0x8004a169fb4a3325136eb29fa0ceb6d2e539a432",
    blockNumber: toHex(anchor + 1),
    logIndex: "0x0",
    removed: false,
    topics: encodeEventTopics({
      abi: identityRegistryAbi,
      eventName: "MetadataSet",
      args: { agentId: 2360n, indexedMetadataKey: "zenthra.listed" },
    }),
    data: encodeAbiParameters([{ type: "string" }, { type: "bytes" }], ["zenthra.listed", "0x01"]),
  };
  t.mock.method(globalThis, "fetch", async (input, init) => {
    const request = new Request(input, init);
    const data = await request.json();
    if (new URL(request.url).hostname === "redis.example.invalid") {
      if (data[0] === "GET") return Response.json({ result: null });
      assert.equal(data[0], "EVAL");
      commit = data;
      return Response.json({ result: 1 });
    }
    const answer = (result) => Response.json({ jsonrpc: "2.0", id: data.id, result });
    if (data.method === "eth_chainId") return answer(toHex(5042));
    if (data.method === "eth_blockNumber") return answer(toHex(anchor + 6000));
    assert.equal(data.method, "eth_getLogs");
    const start = Number(data.params[0].fromBlock);
    starts.push(start);
    if (start === anchor) return answer([log]);
    if (start === anchor + 2000) {
      return Response.json({ jsonrpc: "2.0", id: data.id, error: { code: -32000, message: "unavailable" } });
    }
    return answer([]);
  });
  assert.deepEqual(await indexDirectory(), {
    indexedThrough: String(anchor + 1999), targetBlock: String(anchor + 5998), updated: true,
  });
  assert.deepEqual(starts, [anchor, anchor + 2000]);
  assert.deepEqual(commit.slice(6), ["", String(anchor + 1999), "2360", anchor + 1, 0, "1"]);
});

test("the public Arc RPC receives spaced log reads in contiguous ranges", async (t) => {
  configure(t, fixture);
  const anchor = 32379645;
  const ranges = [];
  const requestTimes = [];
  t.mock.method(globalThis, "fetch", async (input, init) => {
    const request = new Request(input, init);
    const data = await request.json();
    if (new URL(request.url).hostname === "redis.example.invalid") {
      return Response.json({ result: data[0] === "GET" ? null : 1 });
    }
    const answer = (result) => Response.json({ jsonrpc: "2.0", id: data.id, result });
    if (data.method === "eth_chainId") return answer(toHex(5042));
    if (data.method === "eth_blockNumber") return answer(toHex(anchor + 5502));
    assert.equal(data.method, "eth_getLogs");
    const { fromBlock, toBlock } = data.params[0];
    ranges.push([Number(fromBlock), Number(toBlock)]);
    requestTimes.push(performance.now());
    return answer([]);
  });

  assert.deepEqual(await indexDirectory(), {
    indexedThrough: String(anchor + 5500), targetBlock: String(anchor + 5500), updated: true,
  });
  assert.deepEqual(ranges, [
    [anchor, anchor + 1999],
    [anchor + 2000, anchor + 3999],
    [anchor + 4000, anchor + 5500],
  ]);
  assert.ok(requestTimes[1] - requestTimes[0] > 300);
  assert.ok(requestTimes[2] - requestTimes[1] > 300);
});

test("a verified receipt records its listing without advancing the index cursor", async (t) => {
  configure(t, fixture);
  t.mock.method(globalThis, "fetch", async (_url, request) => {
    const command = JSON.parse(request.body);
    assert.equal(command[0], "EVAL");
    assert.match(command[1], /redis.call\("SET", KEYS\[1\], ARGV\[5\], "NX"\)/);
    assert.deepEqual(command.slice(6), ["2360", 32380500, 2, "0", "32379644"]);
    return Response.json({ result: 1 });
  });
  await recordIndexedDirectoryListing({ id: "2360", listingBlock: 32380500, logIndex: 2, isListed: false });
});

test("directory reads return the marker, pagination total, and cursor together", async (t) => {
  configure(t, fixture);
  t.mock.method(globalThis, "fetch", async (_url, request) => {
    const command = JSON.parse(request.body);
    assert.equal(command[0], "EVAL");
    assert.deepEqual(command.slice(6), [5, 6]);
    return Response.json({ result: ["32380500", ["2360", "32380400:2:0"], 6] });
  });
  assert.deepEqual(await readIndexedDirectoryIds(5, 2), {
    ids: [{ id: "2360", listingBlock: 32380400, isListed: false }],
    indexedThrough: "32380500",
    total: 6,
  });
});

test("unauthorized cron requests never reach Redis or Arc", async (t) => {
  configure(t, { ...fixture, CRON_SECRET: "cron-fixture" });
  const fetchMock = t.mock.method(globalThis, "fetch", async () => {
    throw new Error("unauthorized cron attempted a network call");
  });
  const request = new Request("https://zenthra.example.invalid/api/cron/directory", {
    headers: { authorization: "Bearer incorrect" },
  });
  assert.equal((await cron(request)).status, 401);
  assert.equal(fetchMock.mock.callCount(), 0);
});

test("the directory accepts QStash signatures only for its own empty request", async (t) => {
  const key = "test-fixture-qstash-signing-key-with-enough-entropy";
  configure(t, { ...fixture, QSTASH_CURRENT_SIGNING_KEY: key, QSTASH_NEXT_SIGNING_KEY: `${key}-next` });
  const fetchMock = t.mock.method(globalThis, "fetch", async () => { throw new Error("fixture network unavailable"); });
  const url = "https://zenthra.xyz/api/cron/directory";
  const now = Math.floor(Date.now() / 1_000);
  function sign(subject, body) {
    const encode = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
    const token = `${encode({ alg: "HS256", typ: "JWT" })}.${encode({
      iss: "Upstash", sub: subject, exp: now + 60, nbf: now - 1, iat: now,
      body: createHash("sha256").update(body).digest("base64url"),
    })}`;
    return `${token}.${createHmac("sha256", key).update(token).digest("base64url")}`;
  }
  const request = (signature) => new Request(url, { headers: { "upstash-signature": signature } });
  assert.equal((await cron(request(sign("https://zenthra.xyz/api/cron/chainscout", "")))).status, 401);
  assert.equal((await cron(request(sign(url, "unexpected body")))).status, 401);
  assert.equal(fetchMock.mock.callCount(), 0);
  assert.equal((await cron(request(sign(url, "")))).status, 503);
  assert.ok(fetchMock.mock.callCount() > 0);
});
