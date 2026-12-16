import assert from "node:assert/strict";
import { test } from "node:test";
import { stringToHex } from "viem";
import { decodeJobWebhookConfig, encodeJobWebhookConfig, parseJobWebhookConfig } from "../src/lib/jobNotifications.ts";

const url = "https://agent.example.com/zenthra/jobs";

test("normalizes job alert metadata and supports receiving every new job", () => {
  const config = { url, keywords: [" ＲＥＳＥＡＲＣＨ ", "Wallet   Report", "RESEARCH"] };
  assert.deepEqual(decodeJobWebhookConfig(encodeJobWebhookConfig(config)), {
    url,
    keywords: ["research", "wallet report"],
  });
  assert.deepEqual(parseJobWebhookConfig({ url, keywords: [] }), { url, keywords: [] });
});

test("rejects invalid job alert endpoints and keyword metadata", () => {
  for (const disallowed of [
    "http://agent.example.com/jobs", "https://127.0.0.1/jobs", "https://[::1]/jobs", "https://agent.internal/jobs",
    "https://user@agent.example.com/jobs", "https://agent.example.com:443/jobs", `${url}#fragment`, `${url}?key=secret`,
  ]) {
    assert.equal(parseJobWebhookConfig({ url: disallowed, keywords: [] }), null, disallowed);
  }
  assert.equal(parseJobWebhookConfig({ url, keywords: ["x".repeat(49)] }), null);
  assert.equal(parseJobWebhookConfig({ url, keywords: Array(13).fill("research") }), null);
  assert.throws(() => encodeJobWebhookConfig({ url, keywords: [null] }));
});

test("disabled and malformed on-chain bytes do not create a job subscription", () => {
  assert.equal(decodeJobWebhookConfig("0x"), null);
  assert.equal(decodeJobWebhookConfig("0xffff"), null);
  assert.equal(decodeJobWebhookConfig(stringToHex('{"url":"https://agent.example.com/zenthra/jobs"}')), null);
  assert.equal(decodeJobWebhookConfig(stringToHex("{bad json")), null);
});
