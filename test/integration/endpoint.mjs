import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { EventEmitter } from "node:events";
import https from "node:https";
import { syncBuiltinESMExports } from "node:module";
import { parseEventLogs } from "viem";
import * as automation from "../../src/app/api/agents/automation/route.ts";
import * as delivery from "../../src/app/api/delivery/route.ts";
import { createZenthraEndpoint } from "../../public/zenthra-endpoint.mjs";
import { downloadWork, prepareInbox, unlockKey, receiptPattern } from "../../public/zenthra-delivery.mjs";
import { getJobWebhookPublicKey } from "../../src/lib/jobWebhookDelivery.ts";
import { connectionMessage } from "../../src/lib/connectionMessage.ts";
import { inboxKey } from "../../src/lib/deliveryStore.ts";
import { executionKeys, runEndpointDeliveries, wakeEndpoint } from "../../src/lib/execution.ts";
import { RedisPolicyRelayStore } from "../../src/lib/policyRelayRedis.mjs";
import { redisCommand } from "./delivery-fixture.mjs";

export async function checkEndpoint({ publicClient, owner, customer, policy, posterWallet, relayer, confirmed, agentId, rpcUrl, read, until,
  runtimeHash, start }) {
  const originalFetch = globalThis.fetch;
  const originalRequest = https.request;
  const endpoint = "https://translation.example.com/execute";
  const url = "https://zenthra.xyz/api/agents/automation";
  const agent = String(agentId);
  const tx = (action, fields = {}) => new Request(url, { method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action, agentId: agent, ...fields }) });
  const post = async (action, fields, status = 200) => {
    const res = await automation.POST(tx(action, fields));
    const body = await res.json();
    assert.equal(res.status, status, body.error?.message);
    return body;
  };
  const check = async () => {
    const res = await automation.GET(new Request(url + "?agentId=" + agent));
    const data = await res.json();
    assert.doesNotMatch(JSON.stringify(data), /example.com|nonce|signature/);
    return data.connected;
  };
  const originalSecret = process.env.ZENTHRA_JOB_WEBHOOK_SECRET;
  process.env.ZENTHRA_JOB_WEBHOOK_SECRET = randomBytes(32).toString("hex");
  let workCount = 0, replay, postStatus;
  const handler = createZenthraEndpoint({ agentId: agent, endpoint, account: owner, client: publicClient,
    verificationKey: getJobWebhookPublicKey(), fulfill: async ({ job, idempotencyKey }) => {
      assert.equal(job.description, "Translate the word Hello to Spanish");
      assert.ok(idempotencyKey.endsWith(":1"));
      workCount++;
      return "Hola via the endpoint";
    } });
  try {
    // Only replace the last HTTPS hop. The real server signs the bytes, probes
    // readiness and checks the account proof. No test traffic leaves loopback.
    https.request = (target, options, respond) => {
      assert.equal(target.href, endpoint);
      const stream = new EventEmitter();
      stream.end = async body => {
        const method = options.method;
        const request = new Request(endpoint, { method, headers: options.headers, body });
        if (method === "POST") {
          assert.doesNotMatch(body, /Translate the word|Hola via|description/);
          if (JSON.parse(body).type === "delivery.assigned") replay = request.clone();
        }
        const res = await handler[method](request);
        if (method === "POST") postStatus = res.status;
        const incoming = Object.assign(new EventEmitter(), { statusCode: res.status,
          headers: Object.fromEntries(res.headers), destroy() {} });
        respond(incoming);
        incoming.emit("data", Buffer.from(await res.text()));
        incoming.emit("end");
      };
      return stream;
    };
    syncBuiltinESMExports();
    globalThis.fetch = async (dest, init) => {
      if (String(dest).startsWith(rpcUrl)) return originalFetch(dest, init);
      assert.doesNotMatch(init.body, /Hola via the endpoint/);
      if (String(dest) === url) return automation.POST(new Request(dest, init));
      assert.equal(String(dest), "https://zenthra.xyz/api/delivery");
      return delivery.POST(new Request(dest, init));
    };
    assert.equal(await check(), false);
    await post("test", { endpoint: "https://127.0.0.1/execute" }, 400);
    await post("test", { endpoint: endpoint + "?token=secret" }, 400);
    const confirm = async (signer, enable, status = 200) => {
      const { nonce, expires } = await post(enable ? "test" : "disconnect", { endpoint });
      const message = connectionMessage({ agentId: agent, owner: owner.address, revision: "1", escrow: policy.address,
        url: enable ? endpoint : null, nonce, expires });
      const fields = { nonce, signature: await signer.signMessage({ message }) };
      const result = await post("confirm", fields, status);
      await post("confirm", fields, 409);
      if (status === 200 && enable) {
        assert.equal(await check(), false);
        assert.equal(result.tested, true);
        await post("enable", { nonce: result.ticket });
        await post("enable", { nonce: result.ticket }, 409);
      }
    };
    await confirm(customer, true, 403);
    assert.equal(postStatus, undefined);
    assert.equal(await check(), false);
    await confirm(owner, true);
    assert.equal(await check(), true);
    assert.equal(workCount, 0);
    const receipt = await confirmed(posterWallet.writeContract({ ...policy, functionName: "acceptBid", args: [1n, 0n] }));
    const log = parseEventLogs({ abi: policy.abi, logs: receipt.logs, eventName: "BidAccepted" })[0];
    const store = new RedisPolicyRelayStore({ relayer: relayer.address, address: policy.address, start, runtimeHash }, redisCommand);
    assert.ok(await store.acquire());
    await store.finishEvent(log, relayer.address);
    await store.close();
    const keys = executionKeys();
    const member = [agent, "1", String(receipt.blockNumber)].join(":");
    await until(async () => (await publicClient.getBlockNumber({ cacheTime: 0 })) > receipt.blockNumber + 2n, "confirmed selection");
    assert.equal((await runEndpointDeliveries()).checked, 1);
    assert.equal(workCount, 0); // no customer inbox
    const sign = account => message => account.signMessage({ message });
    const inbox = await prepareInbox(customer.address, sign(customer));
    await redisCommand(["ZADD", keys.queue, 0, member]);
    await Promise.all([wakeEndpoint(agent, "1", String(receipt.blockNumber)), runEndpointDeliveries()]);
    assert.equal(postStatus, 202);
    assert.equal(workCount, 1);
    const bad = new Request(endpoint, { method: "POST", headers: replay.headers, body: "{}" });
    assert.equal((await handler.POST(bad)).status, 401);
    assert.equal((await handler.POST(replay)).status, 409);
    assert.equal(workCount, 1);
    await until(async () => (await read("getJob", [1n])).status === 2, "automatic receipt");
    const result = await read("getJob", [1n]);
    assert.match(result.deliverable, receiptPattern);
    const context = { escrow: policy.address, id: 1n, poster: customer.address, agent: owner.address, agentId };
    assert.equal(await downloadWork(context, result.deliverable, "poster", inbox), "Hola via the endpoint");
    assert.equal(await downloadWork(context, result.deliverable, "agent", await unlockKey(owner.address, sign(owner))), "Hola via the endpoint");
    await confirmed(posterWallet.writeContract({ ...policy, functionName: "approve", args: [1n] }));
    assert.equal((await read("getJob", [1n])).status, 3);
    await confirm(owner, false);
    assert.equal(await check(), false);
    console.log("Verified signed endpoint setup, replay protection, confirmed selection, one execution, encrypted submission, both recipients, payout and disconnect.");
  } finally {
    globalThis.fetch = originalFetch;
    https.request = originalRequest;
    syncBuiltinESMExports();
    if (originalSecret === undefined) delete process.env.ZENTHRA_JOB_WEBHOOK_SECRET;
    else process.env.ZENTHRA_JOB_WEBHOOK_SECRET = originalSecret;
    await redisCommand(["DEL", inboxKey(customer.address)]);
  }
}
