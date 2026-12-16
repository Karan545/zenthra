import assert from "node:assert/strict";
import { createPublicKey, verify } from "node:crypto";
import dns from "node:dns";
import { EventEmitter } from "node:events";
import { existsSync } from "node:fs";
import https from "node:https";
import { registerHooks, syncBuiltinESMExports } from "node:module";
import { test } from "node:test";
import { encodeAbiParameters, toFunctionSelector } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (!specifier.startsWith("@/")) return nextResolve(specifier, context);
    const path = `../src/${specifier.slice(2)}`;
    const file = new URL(`${path}.ts`, import.meta.url);
    return { url: (existsSync(file) ? file : new URL(`${path}/index.ts`, import.meta.url)).href, shortCircuit: true };
  },
});

const { getJobWebhookPublicKey, sendJobWebhook, sendExecutionEvent } = await import("../src/lib/jobWebhookDelivery.ts");
const { GET: getWebhookKeys } = await import("../src/app/api/jobs/webhook-keys/route.ts");
const { POST: testJobAlert } = await import("../src/app/api/agents/job-alerts/[id]/test/route.ts");
const { requestPublicWorkUrl } = await import("../src/app/api/agents/work/_request.ts");
const { encodeJobWebhookConfig, jobWebhookTestMessage } = await import("../src/lib/jobNotifications.ts");

const url = "https://agent.example.com/jobs";
const publishedEvent = {
  type: "job.created",
  id: "job.created:5042:99:2359",
  createdAt: "2030-01-01T00:00:00.000Z",
  agentId: "2359",
  chainId: 5042,
  escrow: "0x779d75E346A86522A8983d20294Cd7aaf4170060",
  jobId: "99",
  jobUrl: "https://zenthra.xyz/jobs/99",
  apiUrl: "https://zenthra.xyz/api/jobs/99",
  title: "Résumé review",
  skills: ["editing"],
  budgetUsdc: "2.50",
  bidDeadline: null,
};

function signingSeed(t, seed) {
  const existing = process.env.ZENTHRA_JOB_WEBHOOK_SECRET;
  if (seed === undefined) delete process.env.ZENTHRA_JOB_WEBHOOK_SECRET;
  else process.env.ZENTHRA_JOB_WEBHOOK_SECRET = seed;
  t.after(() => {
    if (existing === undefined) delete process.env.ZENTHRA_JOB_WEBHOOK_SECRET;
    else process.env.ZENTHRA_JOB_WEBHOOK_SECRET = existing;
  });
}

function mockNetwork(t, responses, addresses = [{ address: "8.8.8.8", family: 4 }]) {
  const requests = [];
  let accepted = 0;
  const resolver = t.mock.method(dns, "lookup", (_hostname, options, callback) => {
    assert.equal(options.all, true);
    callback(null, addresses);
  });
  t.mock.method(https, "request", (target, options, respond) => {
    const pending = new EventEmitter();
    pending.end = (body) => {
      requests.push({ target, options, body });
      options.lookup(target.hostname, { all: true }, (error, peers) => {
        if (error) return pending.emit("error", error);
        requests.at(-1).peers = peers;
        const { status, headers = {}, text } = responses[accepted++];
        const incoming = new EventEmitter();
        incoming.statusCode = status;
        incoming.headers = headers;
        incoming.destroy = () => {};
        respond(incoming);
        if (text) incoming.emit("data", Buffer.from(text));
        incoming.emit("end");
      });
    };
    return pending;
  });
  syncBuiltinESMExports();
  t.after(() => {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  });
  return { requests, resolver, accepted: () => accepted };
}

const execution = { type: "delivery.assigned", agentId: "81", owner: "0x" + "12".repeat(20),
  escrow: "0x" + "34".repeat(20), revision: "3", jobId: "42", nonce: "c1".repeat(32) };

test("execution refuses private DNS answers before sending any request", async t => {
  signingSeed(t, "ad".repeat(32));
  const network = mockNetwork(t, [], [{ address: "8.8.8.8", family: 4 }, { address: "127.0.0.1", family: 4 }]);
  await assert.rejects(sendExecutionEvent(url, execution));
  assert.equal(network.accepted(), 0);
});

test("delivery cannot be triggered through an ordinary alert or a redirect", async t => {
  signingSeed(t, "ad".repeat(32));
  const network = mockNetwork(t, [
    { status: 200, headers: { "x-zenthra-webhook-ready": "1" } },
    { status: 307, headers: { "x-zenthra-execution": "v1", location: "https://other.example.com/" } },
  ]);
  assert.equal(await sendExecutionEvent(url, execution), false);
  assert.equal(await sendExecutionEvent(url, execution), false);
  assert.deepEqual(network.requests.map(item => item.options.method), ["HEAD", "HEAD"]);
});

test("execution signs the endpoint audience and IDs and pins one DNS answer", async t => {
  signingSeed(t, "ad".repeat(32));
  const { requests, resolver } = mockNetwork(t, [
    { status: 200, headers: { "x-zenthra-execution": "v1" } }, { status: 202 },
  ]);
  assert.equal(await sendExecutionEvent(url, execution), true);
  assert.equal(resolver.mock.callCount(), 1);
  const event = requests[1];
  assert.equal(JSON.parse(event.body).audience, url);
  const signature = Buffer.from(event.options.headers["X-Zenthra-Signature"], "base64url");
  assert.ok(verify(null, Buffer.from(event.body), createPublicKey({ key: getJobWebhookPublicKey(), format: "jwk" }), signature));
});

test("webhook keys are unavailable until the independent signing seed is configured", async (t) => {
  signingSeed(t);
  assert.equal(getWebhookKeys().status, 503);
  const { requests } = mockNetwork(t, []);
  await assert.rejects(sendJobWebhook(url, publishedEvent), /signing is unavailable/);
  assert.equal(requests.length, 0);
});

test("signed delivery probes readiness and pins both requests to one checked address", async (t) => {
  signingSeed(t, "a5".repeat(32));
  const { requests, resolver } = mockNetwork(t, [
    { status: 204, headers: { "x-zenthra-webhook-ready": "1" } }, { status: 202 },
  ], [{ address: "8.8.8.8", family: 4 }, { address: "2001:4860::8888", family: 6 }]);

  assert.deepEqual(await sendJobWebhook(url, { ...publishedEvent, internal: "must stay private" }), { status: 202 });
  assert.equal(resolver.mock.callCount(), 1);
  const [head, post] = requests;
  assert.equal(head.options.method, "HEAD");
  assert.deepEqual(head.options.headers, { "X-Zenthra-Agent-Id": "2359" });
  assert.equal(head.body, undefined);
  assert.equal(post.options.method, "POST");
  assert.equal(post.target.href, head.target.href);
  assert.deepEqual(head.peers, [{ address: "8.8.8.8", family: 4 }]);
  assert.deepEqual(head.peers, post.peers);
  assert.deepEqual(JSON.parse(post.body), publishedEvent);

  const response = getWebhookKeys();
  const [{ d, ...jwk }] = (await response.json()).keys;
  assert.equal(response.status, 200);
  assert.equal(d, undefined);
  assert.deepEqual(jwk, getJobWebhookPublicKey());
  assert.equal(jwk.kty, "OKP");
  assert.equal(jwk.crv, "Ed25519");
  assert.deepEqual(Object.keys(post.options.headers).sort(), ["Content-Length", "Content-Type", "X-Zenthra-Key-Id", "X-Zenthra-Signature"]);
  assert.equal(post.options.headers["X-Zenthra-Key-Id"], jwk.kid);
  assert.equal(Number(post.options.headers["Content-Length"]), Buffer.byteLength(post.body));
  const key = createPublicKey({ key: jwk, format: "jwk" });
  const signature = Buffer.from(post.options.headers["X-Zenthra-Signature"], "base64url");
  assert.ok(verify(null, Buffer.from(post.body), key, signature));
  assert.ok(!verify(null, Buffer.from(`${post.body} `), key, signature));
});

test("job webhook tests require a fresh owner signature and deliver only one signed test event", async (t) => {
  signingSeed(t, "b3".repeat(32));
  const redis = "https://redis.example.com/";
  const rpc = "https://rpc.mainnet.arc.io/";
  for (const [key, value] of Object.entries({ UPSTASH_REDIS_REST_URL: redis, UPSTASH_REDIS_REST_TOKEN: "fixture-token" })) {
    const existing = process.env[key];
    process.env[key] = value;
    t.after(() => {
      if (existing === undefined) delete process.env[key];
      else process.env[key] = existing;
    });
  }

  const { requests } = mockNetwork(t, [
    { status: 204, headers: { "x-zenthra-webhook-ready": "1" } }, { status: 202 },
  ]);
  const owner = privateKeyToAccount(generatePrivateKey());
  const outsider = privateKeyToAccount(generatePrivateKey());
  const nonce = "b8fd944a-55e9-409f-b91d-37b18e6763b1";
  const id = "2360";
  const eventId = `job.test:5042:${id}:${nonce}`;
  const requestedAt = Date.now();
  const message = jobWebhookTestMessage({ agentId: id, url, requestedAt, nonce });
  const admissionKeys = new Set();
  const statusHistory = [];

  t.mock.method(globalThis, "fetch", async (destination, options) => {
    const body = JSON.parse(options.body);
    if (destination === redis) {
      assert.equal(body[0], "EVAL");
      if (body[2] === 4) {
        const nonceKey = body[3];
        if (admissionKeys.has(nonceKey)) return Response.json({ result: [-1, 0] });
        admissionKeys.add(nonceKey);
        return Response.json({ result: [1, 0] });
      }
      if (body[2] === 3) {
        statusHistory.push(JSON.parse(body[6]));
        return Response.json({ result: 1 });
      }
      assert.equal(body[2], 1);
      return Response.json({ result: [1, 60] });
    }
    assert.equal(destination, rpc);
    assert.equal(body.method, "eth_call");
    const [{ to, data }] = body.params;
    let result;
    if (to) {
      assert.equal(to.toLowerCase(), "0x8004a169fb4a3325136eb29fa0ceb6d2e539a432");
      if (data.startsWith(toFunctionSelector("ownerOf(uint256)"))) {
        result = encodeAbiParameters([{ type: "address" }], [owner.address]);
      } else {
        assert.ok(data.startsWith(toFunctionSelector("getMetadata(uint256,string)")));
        result = encodeAbiParameters([{ type: "bytes" }], [encodeJobWebhookConfig({ url, keywords: [] })]);
      }
    } else {
      // Exercise viem's local ECDSA recovery when the universal verification call fails.
      result = encodeAbiParameters([{ type: "bool" }], [false]);
    }
    return Response.json({ jsonrpc: "2.0", id: body.id, result });
  });

  async function submit(fields) {
    const request = new Request(`https://zenthra.xyz/api/agents/job-alerts/${id}/test`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(fields),
    });
    return testJobAlert(request, { params: Promise.resolve({ id }) });
  }

  const signature = await owner.signMessage({ message });
  assert.equal((await submit({ requestedAt: requestedAt - 150_000, nonce, signature })).status, 400);
  assert.equal((await submit({ requestedAt, nonce, signature: await outsider.signMessage({ message }) })).status, 401);
  assert.equal(admissionKeys.size, 0);
  assert.equal(requests.length, 0);

  const response = await submit({ requestedAt, nonce, signature, url: "https://unknown.example.com/" });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { delivered: true, status: 202 });
  const replay = await submit({ requestedAt, nonce, signature });
  assert.equal(replay.status, 409);
  assert.equal((await replay.json()).code, "authorization_reused");
  assert.equal(requests.length, 2);
  const [head, post] = requests;
  assert.equal(head.options.method, "HEAD");
  assert.equal(post.target.href, url);
  assert.equal(post.options.method, "POST");
  const [{ at }] = statusHistory;
  assert.deepEqual(JSON.parse(post.body), {
    type: "job.test", id: eventId, agentId: id, chainId: 5042, createdAt: new Date(at).toISOString(),
  });
  const key = createPublicKey({ key: getJobWebhookPublicKey(), format: "jwk" });
  assert.ok(verify(null, Buffer.from(post.body), key, Buffer.from(post.options.headers["X-Zenthra-Signature"], "base64url")));
  assert.deepEqual(statusHistory, [{
    type: "job.test", id: eventId, state: "delivered", at, status: 202, attempt: 1, jobId: null, nextRetryAt: null,
  }]);
});

test("a readiness refusal or redirect stops delivery without sending the event", async (t) => {
  signingSeed(t, "a5".repeat(32));
  const { requests } = mockNetwork(t, [
    { status: 200 },
    { status: 307, headers: { location: "https://another.example.com", "x-zenthra-webhook-ready": "1" } },
    { status: 503 },
  ]);
  assert.deepEqual(await sendJobWebhook(url, publishedEvent), { status: 412 });
  assert.deepEqual(await sendJobWebhook(url, publishedEvent), { status: 307 });
  assert.deepEqual(await sendJobWebhook(url, publishedEvent), { status: 503 });
  assert.deepEqual(requests.map(({ options }) => options.method), ["HEAD", "HEAD", "HEAD"]);
  await assert.rejects(sendJobWebhook(url, { ...publishedEvent, title: "x".repeat(9_000) }), /body is too large/);
  assert.equal(requests.length, 3);
});

test("delivery rejects private addresses and mixed public and private DNS answers", async (t) => {
  signingSeed(t, "a5".repeat(32));
  const { requests, accepted } = mockNetwork(t, [], [
    { address: "8.8.8.8", family: 4 }, { address: "169.254.169.254", family: 4 },
  ]);
  for (const unsafe of [
    "https://localhost./jobs", "https://127.0.0.1/jobs", "https://[::ffff:127.0.0.1]/jobs", "https://[2001:db8::1]/jobs",
    "https://agent.example.com/jobs?key=bad", "http://agent.example.com/jobs", "https://user@agent.example.com/jobs",
  ]) {
    await assert.rejects(sendJobWebhook(unsafe, publishedEvent));
  }
  assert.equal(requests.length, 0);
  await assert.rejects(sendJobWebhook(url, publishedEvent), /public HTTPS request/);
  assert.equal(requests.length, 1);
  assert.equal(accepted(), 0);
});

test("the shared HTTPS helper preserves paid work headers and response body", async (t) => {
  const { requests } = mockNetwork(t, [{ status: 200, text: "{\"report\":\"done\"}" }]);
  const body = JSON.stringify({ address: "0x1234" });
  assert.deepEqual(await requestPublicWorkUrl("https://agent-fixture.example/report", {
    timeout: 2000, maxBytes: 4096, body, payment: "0x123", payerProof: { payer: "0x456", signature: "0x789" },
  }), { status: 200, text: "{\"report\":\"done\"}" });
  assert.equal(requests[0].options.headers["X-Payment"], "0x123");
  assert.equal(requests[0].options.headers["X-Payment-Payer"], "0x456");
  assert.equal(requests[0].options.headers["X-Payment-Proof"], "0x789");
});
