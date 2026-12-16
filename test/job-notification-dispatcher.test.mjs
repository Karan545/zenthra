import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { registerHooks } from "node:module";
import { test } from "node:test";

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith("@/")) {
      return { url: new URL(`../src/${specifier.slice(2)}.ts`, import.meta.url).href, shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
});

const { dispatchJobNotifications, enqueueJobNotification, matchesJobNotification } =
  await import("../src/lib/jobNotificationDispatcher.ts");
const { getJobAlertStatus, jobAlertStatusKeys, recordJobAlertAttempt } =
  await import("../src/lib/jobNotificationStatus.ts");

const epoch = Date.parse("2026-11-23T09:00:00.000Z");
const notice = {
  url: "https://agent.example.com/jobs",
  event: {
    type: "job.created", id: "5042:escrow:17:2359", createdAt: new Date(epoch).toISOString(), agentId: "2359",
    chainId: 5042, escrow: "0x779d75E346A86522A8983d20294Cd7aaf4170060", jobId: "17",
    jobUrl: "https://zenthra.xyz/jobs/17", apiUrl: "https://zenthra.xyz/api/jobs/17", title: "Wallet report",
    skills: ["wallet research"], budgetUsdc: "2", bidDeadline: null,
  },
};

function createTestQueue() {
  const pending = new Map();
  const scores = new Map();
  const history = new Map();
  const retries = new Map();
  const lastDelivered = new Map();
  let nowMs = epoch;
  let failNextSettlement = false;
  const now = () => nowMs;

  async function redis(args) {
    if (args[0] === "ZRANGEBYSCORE") {
      assert.match(args[1], /\{job-webhooks-v1\}:due$/);
      assert.deepEqual(args.slice(2, 6), ["-inf", nowMs, "LIMIT", 0]);
      return [...scores].filter(([, timestamp]) => timestamp <= nowMs)
        .sort((a, b) => a[1] - b[1]).slice(0, args[6]).map(([id]) => id);
    }

    const [kind, script, keyCount] = args;
    assert.equal(kind, "EVAL");
    const keys = args.slice(3, 3 + keyCount);
    const argv = args.slice(3 + keyCount);
    assert.ok(keys.every((key) => key.includes("{job-webhooks-v1}")));
    if (script.includes('"LRANGE"')) {
      const [historyKey, retryKey, successKey] = keys;
      const [limit, now] = argv;
      return [(history.get(historyKey) ?? []).slice(0, limit),
        [...(retries.get(retryKey)?.values() ?? [])].filter((expires) => expires > now).length,
        String(lastDelivered.get(successKey) ?? 0)];
    }
    if (keyCount === 3) {
      const [historyKey] = keys;
      const [entry, , ttl, limit] = argv;
      assert.match(script, /writeStatus/);
      assert.equal(ttl, 14 * 24 * 60 * 60);
      history.set(historyKey, [entry, ...(history.get(historyKey) ?? [])].slice(0, limit));
      return 1;
    }
    const [queueKey, stateKey, historyKey, retryKey, successKey] = keys;
    const [id, a, b, c, at, deadline, status, delivered, ttl, limit] = argv;
    assert.match(queueKey, /\{job-webhooks-v1\}:due$/);
    assert.equal(stateKey, `zenthra:5042:{job-webhooks-v1}:notice:${id}`);
    if (script.includes('"EXISTS"')) {
      if (pending.has(id)) return 0;
      assert.equal(c, 3 * 24 * 60 * 60);
      pending.set(id, { payload: a, attempt: 0, expires: b + c * 1000 });
      scores.set(id, b);
      return 1;
    }

    const state = pending.get(id);
    if (script.includes('"ZSCORE"')) {
      if (!scores.has(id) || scores.get(id) > a) return null;
      if (!state?.payload) {
        scores.delete(id);
        return null;
      }
      state.attempt++;
      state.lease = c;
      scores.set(id, b);
      return [state.payload, state.attempt];
    }

    assert.match(script, /HGET.+lease/);
    if (failNextSettlement) {
      failNextSettlement = false;
      throw new Error("Redis lost the response to settlement");
    }
    if (state?.lease !== a) return 0;
    if (historyKey) {
      assert.equal(keyCount, 5);
      assert.equal(ttl, 14 * 24 * 60 * 60);
      if (status) history.set(historyKey, [status, ...(history.get(historyKey) ?? [])].slice(0, limit));
      const pendingRetries = retries.get(retryKey) ?? new Map();
      retries.set(retryKey, pendingRetries);
      for (const [id, expiry] of pendingRetries) if (expiry <= at) pendingRetries.delete(id);
      if (b > 0 && Math.min(deadline, state.expires) > at) pendingRetries.set(id, Math.min(deadline, state.expires));
      else pendingRetries.delete(id);
      if (delivered && delivered >= (lastDelivered.get(successKey) ?? 0)) lastDelivered.set(successKey, delivered);
    }
    if (b > 0) {
      delete state.lease;
      scores.set(id, b);
    } else {
      assert.equal(c, 14 * 24 * 60 * 60);
      pending.set(id, { complete: true });
      scores.delete(id);
    }
    return 1;
  }

  return {
    add: (value = notice) => enqueueJobNotification(value, { redis, now }),
    tick: (send, isEligible = async () => true, limits = {}) =>
      dispatchJobNotifications({ redis, now, send, isEligible, ...limits }),
    getStatus: (id = notice.event.agentId, url = notice.url) => getJobAlertStatus(id, url, { redis, now }),
    recordStatus: (entry) => recordJobAlertAttempt(entry, redis),
    next: (ms) => { nowMs += ms; },
    failSettlement: () => { failNextSettlement = true; },
  };
}

test("keyword matching uses whole normalized phrases across titles, summaries, and skills", () => {
  const job = { title: "WＡＬＬＥＴ-REPORT", description: "Explain tokenomics", skills: ["Infrastructure", "C++"] };
  assert.equal(matchesJobNotification([], job), true);
  assert.equal(matchesJobNotification(["wallet report"], job), true);
  assert.equal(matchesJobNotification([" infrastructure  "], job), true);
  assert.equal(matchesJobNotification([" C++"], job), true);
  assert.equal(matchesJobNotification(["token"], job), false);
  assert.equal(matchesJobNotification(["report explain", "{strange}", "  "], job), false);
});

test("one delivery lease prevents overlapping workers from duplicating a successful notice", async () => {
  const queue = createTestQueue();
  assert.equal(await queue.add(), true);
  assert.equal(await queue.add(), false);
  let sends = 0;
  const statuses = await Promise.all([queue.tick(send), queue.tick(send)]);
  function send(url, event) {
    sends++;
    assert.equal(url, notice.url);
    assert.equal(event.id, notice.event.id);
    return Promise.resolve({ status: 204 });
  }
  assert.equal(sends, 1);
  assert.equal(statuses[0].delivered + statuses[1].delivered, 1);
  assert.equal((await queue.getStatus()).attempts.length, 1);
  assert.equal(await queue.add(), false);
});

test("transient 429, unavailable network, and 503 responses are retried with backoff", async () => {
  const queue = createTestQueue();
  await queue.add();
  let attempts = 0;
  async function send(_url, event) {
    assert.equal(event.id, notice.event.id);
    attempts++;
    if (attempts === 2) throw new Error("Connection lost");
    return { status: attempts === 1 ? 429 : attempts === 3 ? 503 : 200 };
  }
  for (const delay of [60_000, 120_000, 240_000]) {
    assert.equal((await queue.tick(send)).retried, 1);
    const status = await queue.getStatus();
    assert.equal(status.pendingRetries, 1);
    assert.equal(status.lastDeliveredAt, null);
    assert.equal(status.attempts[0].state, "retrying");
    assert.equal(status.attempts[0].nextRetryAt, status.attempts[0].at + delay);
    queue.next(delay - 1);
    assert.equal((await queue.tick(send)).retried, 0);
    queue.next(1);
  }
  assert.equal((await queue.tick(send)).delivered, 1);
  assert.equal(attempts, 4);
  const status = await queue.getStatus();
  assert.equal(status.pendingRetries, 0);
  assert.equal(status.lastDeliveredAt, status.attempts[0].at);
  assert.deepEqual(status.attempts.map((entry) => [entry.state, entry.status, entry.attempt]), [
    ["delivered", 200, 4], ["retrying", 503, 3], ["retrying", null, 2], ["retrying", 429, 1],
  ]);
});

test("an expired job or invalidated subscription is discarded without POST", async () => {
  const queue = createTestQueue();
  await queue.add();
  await queue.add({ ...notice, event: { ...notice.event, id: `${notice.event.id}:expired`, bidDeadline: new Date(epoch).toISOString() } });
  let eligibilityChecks = 0;
  const result = await queue.tick(() => assert.fail("delivered an ineligible notice"), async () => {
    eligibilityChecks++;
    return false;
  });
  assert.deepEqual(result, { delivered: 0, discarded: 2, retried: 0 });
  assert.equal(eligibilityChecks, 1);
  assert.deepEqual(await queue.getStatus(), { enabled: true, lastDeliveredAt: null, pendingRetries: 0, attempts: [] });
});

test("a lost Redis settlement makes the same event claimable after the lease expires", async () => {
  const queue = createTestQueue();
  await queue.add();
  const deliveries = [];
  const send = async (_url, event) => { deliveries.push(event.id); return { status: 200 }; };
  queue.failSettlement();
  await assert.rejects(queue.tick(send), /lost the response/);
  assert.deepEqual((await queue.getStatus()).attempts, []);
  assert.equal((await queue.tick(send)).delivered, 0);
  queue.next(60_000);
  assert.equal((await queue.tick(send)).delivered, 1);
  assert.equal((await queue.getStatus()).attempts.length, 1);
  assert.deepEqual(deliveries, [notice.event.id, notice.event.id]);
});

test("revoking eligibility or passing a deadline removes a pending retry without a fictitious delivery", async () => {
  const queue = createTestQueue();
  await queue.add({ ...notice, event: { ...notice.event, bidDeadline: new Date(epoch + 120_000).toISOString() } });
  await queue.tick(async () => ({ status: 503 }));
  assert.equal((await queue.getStatus()).pendingRetries, 1);
  queue.next(120_000);
  assert.equal((await queue.getStatus()).pendingRetries, 0);
  await queue.tick(() => assert.fail("delivered an expired notice"));
  await queue.add({ ...notice, event: { ...notice.event, id: `${notice.event.id}:revoked` } });
  await queue.tick(async () => ({ status: 503 }));
  queue.next(60_000);
  assert.equal((await queue.getStatus()).pendingRetries, 1);
  await queue.tick(() => assert.fail("delivered a revoked notice"), async () => false);
  assert.equal((await queue.getStatus()).pendingRetries, 0);
  assert.deepEqual((await queue.getStatus()).attempts.map(({ state }) => state), ["retrying", "retrying"]);
});

test("test status is bounded and isolated by agent and URL", async () => {
  const queue = createTestQueue();
  await queue.add();
  await queue.tick(async () => ({ status: 200 }));
  assert.deepEqual(jobAlertStatusKeys("02359", notice.url), jobAlertStatusKeys("2359", notice.url));
  for (let index = 0; index < 25; index++) {
    await queue.recordStatus({
      agentId: "0002359", url: notice.url, type: "job.test", id: `test:${index}`, at: epoch + 1 + index,
      state: "delivered", status: 204, attempt: 1, jobId: null, nextRetryAt: null,
    });
  }
  const status = await queue.getStatus();
  assert.equal(status.attempts.length, 20);
  assert.equal(status.attempts[0].id, createHash("sha256").update("test:24").digest("hex"));
  assert.equal(status.lastDeliveredAt, epoch);
  assert.deepEqual(await queue.getStatus("2359", "https://agent.example.com/another"), {
    enabled: true, attempts: [], pendingRetries: 0, lastDeliveredAt: null,
  });
  assert.deepEqual(await queue.getStatus("2359", null), {
    enabled: false, attempts: [], pendingRetries: 0, lastDeliveredAt: null,
  });
});
