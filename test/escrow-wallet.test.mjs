import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createContext, runInContext } from "node:vm";

const html = readFileSync(new URL("../scripts/escrow-wallet.html", import.meta.url), "utf8");
const script = html.split("<script>")[1].split("</script>")[0];

test("reviewing the deployment only reads the chain and a second click cannot send another wallet request", async () => {
  const wallet = "0x0000000000000000000000000000000000000009";
  const hash = "0x" + "13".repeat(32);
  const values = new Map();
  const elements = Object.fromEntries(Array.from(html.matchAll(/id="([^"]+)"/g), match => [match[1], {}]));
  let sent = 0;
  let finish;
  const waiting = new Promise(resolve => { finish = resolve; });
  const context = createContext({
    document: { getElementById: id => elements[id] },
    localStorage: { getItem: key => values.get(key), setItem: (key, value) => values.set(key, value) },
    window: { ethereum: { request: async ({ method, params }) => {
      if (method === "eth_accounts" || method === "eth_requestAccounts") return [wallet];
      if (method === "eth_chainId") return "0x13b2";
      assert.equal(method, "eth_sendTransaction");
      assert.equal(params[0].from, wallet);
      assert.equal(params[0].value, "0x0");
      assert.equal(params[0].data, "0xab");
      assert.equal(params[0].to, undefined);
      sent++;
      await waiting;
      return hash;
    } } },
    fetch: async path => Response.json(path.startsWith("/quote?") ? { funded: true, data: "0xab", estimate: "0.09", balance: "1", hash: "test" } :
      { transaction: hash, address: wallet, block: "19" }),
  });
  runInContext(script, context);
  await elements.connect.onclick();
  assert.equal(sent, 0);
  assert.equal(elements.deploy.disabled, true);
  elements.confirm.checked = true;
  elements.confirm.onchange();
  const first = elements.deploy.onclick();
  elements.confirm.onchange();
  await elements.deploy.onclick();
  finish();
  await first;
  assert.equal(sent, 1);
  assert.equal(values.get("zenthra-policy-v2-deployment"), hash);
  assert.match(elements.status.textContent, /Deployment verified/);
});
