import test from "node:test";
import assert from "node:assert/strict";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { getInbox, prepareInbox, unlockKey, registrationMessage, verifiedKey, isSigned, sealWork,
  openWork, receiptFor, receiptPattern, downloadWork, sealPart, challengeContext, uploadWork } from "../public/zenthra-delivery.mjs";

const account = () => privateKeyToAccount(generatePrivateKey());
const sign = user => message => user.signMessage({ message });
const unlock = user => unlockKey(user.address, sign(user));
const [customer, worker, other] = [account(), account(), account()];
const job = { id: 5n, escrow: account().address, poster: customer.address, agent: worker.address, agentId: 73n };
const text = "Unpublished research — 仅限客户 🔒";
const [a, b, c] = await Promise.all([customer, worker, other].map(unlock));
const record = { key: a.key, signature: await sign(customer)(registrationMessage(customer.address, a.key)) };

test("dependency updates preserve the original v1 inbox public key", async () => {
  // Public test scalar 1. Only the derived public inbox key is stored here.
  const fixture = privateKeyToAccount("0x" + "01".padStart(64, "0"));
  const expected = "0x04caaf1e47323d37bd0f347e801426a1a8e504156158f86d08d75f5d52705c73ee188fcfa1b10e21c8d0a1c7926b0ea4352ef62efa40474f709619e091942d6f12";
  assert.equal((await unlock(fixture)).key, expected);
});

test("unlock signatures are deterministic and local, and registrations cannot substitute another key", async () => {
  const signatures = [];
  const published = [];
  const inbox = await prepareInbox(customer.address, async message => {
    const sig = await sign(customer)(message);
    signatures.push(sig); return sig;
  }, async body => {
    published.push(JSON.stringify(body));
    return { record: body.action === "key" ? null : record };
  });
  assert.equal(inbox.key, a.key);
  assert.equal(signatures[0], signatures[1]);
  assert.ok(!published.join("").includes(signatures[0]));
  assert.ok(published.join("").includes(record.signature));
  await assert.rejects(verifiedKey(other.address, record));
  await assert.rejects(verifiedKey(customer.address, { ...record, key: c.key }));
  assert.equal(await getInbox(customer.address, async () => ({ record })), a.key);
  assert.equal(await isSigned(other.address, registrationMessage(customer.address, a.key), record.signature), false);
});

test("both recipients open the same work and unrelated wallets cannot open a copied envelope", async () => {
  const { envelope, receipt } = await sealWork(job, text, a.key, b.key);
  assert.match(receipt, receiptPattern);
  assert.ok(!JSON.stringify(envelope).includes(text));
  assert.notEqual(receipt, (await sealWork(job, text, a.key, b.key)).receipt);
  for (const [role, user, wrong] of [["poster", customer, b], ["agent", worker, a]]) {
    assert.equal(await openWork(job, receipt, envelope, role, await unlock(user)), text);
    await assert.rejects(openWork(job, receipt, envelope, role, c));
    await assert.rejects(openWork(job, receipt, envelope, role, wrong));
    await assert.rejects(openWork(job, receipt, envelope, role, { ...c, key: envelope[role].key }));
  }
});

test("tampering, cross-job copies and cross-escrow copies fail even if the attacker recomputes the receipt", async () => {
  const { envelope, receipt } = await sealWork(job, text, a.key, b.key);
  for (const change of [{ id: 4n }, { agentId: 72n }, { agent: other.address }, { escrow: other.address }, { poster: other.address }]) {
    const different = { ...job, ...change };
    await assert.rejects(openWork(different, receiptFor(different, envelope), envelope, "poster", a));
  }
  envelope.poster.ct = envelope.poster.ct.slice(0, -2) + (envelope.poster.ct.endsWith("00") ? "01" : "00");
  await assert.rejects(openWork(job, receipt, envelope, "poster", a));
  await assert.rejects(openWork(job, receiptFor(job, envelope), envelope, "poster", a));
  await assert.rejects(sealWork(job, "x".repeat(1201), a.key, b.key));
  await assert.rejects(sealWork(job, " ", a.key, b.key));
});

test("download challenge is role-bound, cannot decrypt a report, and storage errors stop submission", async () => {
  const { envelope, receipt } = await sealWork(job, text, a.key, b.key);
  const proof = "0x" + "ab".repeat(32);
  const challenge = await sealPart(a.key, proof, challengeContext(job, receipt, "poster"));
  const request = async body => {
    if (body.action === "challenge") return { challenge };
    assert.equal(body.proof, proof);
    return { envelope };
  };
  assert.equal(await downloadWork(job, receipt, "poster", a, request), text);
  await assert.rejects(downloadWork(job, receipt, "agent", a, request));
  await assert.rejects(downloadWork(job, receipt, "poster", c, request));
  await assert.rejects(downloadWork(job, receipt, "poster", a, async () => ({ challenge: envelope.poster })));
  await assert.rejects(uploadWork(job, text, worker.address, sign(worker), async () => ({ record: null })));
  await assert.rejects(uploadWork(job, text, worker.address, sign(worker), async body =>
    body.action === "key" ? { record } : { receipt: "forged" }));
});
