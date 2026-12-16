import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmdirSync, unlinkSync } from "node:fs";
import { registerHooks } from "node:module";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { createPublicClient, createWalletClient, encodeFunctionData, http, isAddressEqual, keccak256, parseEther, stringToHex, toHex } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { multicall3Bytecode } from "../../node_modules/viem/_esm/constants/contracts.js";
import { assignedJobs, escrowV2, prepareAssignment } from "../../public/zenthra-agent.mjs";
import { contractsOutput, deploymentQuote, verifyPolicyAddress, releaseHash } from "../../scripts/check-policy-deployment.mjs";

const artifact = (path) => JSON.parse(readFileSync(new URL(path, contractsOutput), "utf8"));
const v2 = artifact("ZenthraJobEscrowV2.sol/ZenthraJobEscrowV2.json");
const v1 = artifact("ZenthraJobEscrow.sol/ZenthraJobEscrow.json");
const token = artifact("ZenthraJobEscrow.t.sol/EscrowTestUSDC.json");
const registry = artifact("ZenthraJobEscrow.t.sol/EscrowTestIdentityRegistry.json");
const registryAddress = "0x8004A169FB4a3325136EB29fA0ceB6D2e539a432";
const tokenAddress = "0x3600000000000000000000000000000000000000";
const customer = privateKeyToAccount(generatePrivateKey());
const owner = privateKeyToAccount(generatePrivateKey());
const agentId = 12001n;
const relayKey = generatePrivateKey();
const relayer = privateKeyToAccount(relayKey);
const relayScript = fileURLToPath(new URL("../../scripts/relay-policy-bids.mjs", import.meta.url));
const anvilBin = process.env.ANVIL_BIN || "anvil";
const dir = mkdtempSync(join(tmpdir(), "zenthra-policy-e2e-"));
const reserved = createServer();
reserved.listen(0, "127.0.0.1");
await once(reserved, "listening");
const { port } = reserved.address();
await new Promise(resolve => reserved.close(resolve));
const rpcUrl = `http://127.0.0.1:${port}`;
const chain = { id: 5042, name: "Local Arc", nativeCurrency: { name: "USDC", symbol: "USDC", decimals: 18 },
  rpcUrls: { default: { http: [rpcUrl] } } };
const publicClient = createPublicClient({ chain, transport: http(rpcUrl, { retryCount: 0 }), pollingInterval: 100 });
const wallet = (account) => createWalletClient({ account, chain, transport: http(rpcUrl) });
const posterWallet = wallet(customer);
const agentWallet = wallet(owner);
const board = (address, abi) => ({ address, abi });
const coin = board(tokenAddress, token.abi);
const fee = parseEther("0.002");
const quote = 10000n;
const maxBudget = 20000n;
const children = [];
const hosted = process.argv.includes("--hosted");
// On hosted integration runs, only use a fresh test namespace in the supplied Redis.
// All signing and all blockchain traffic still use disposable accounts and local Anvil.
const testKeys = new Set();
const prefix = `zenthra:{policy-relay:5042:${relayer.address.toLowerCase()}}`;
const sandboxPrefix = `zenthra-test:{bidding:${relayer.address.toLowerCase()}}`;
const { redisCommand } = await import("../../src/lib/redis.ts");
async function testRedis(command) {
  const expected = command[0] === "EVAL" ? command.slice(3, 3 + command[2]) : command.slice(1, 2);
  assert.ok(expected.length > 0 && expected.every(key => key.startsWith(prefix + ":")));
  const isolated = command.map(arg => {
    if (!expected.includes(arg)) return arg;
    const key = sandboxPrefix + arg.slice(prefix.length);
    testKeys.add(key);
    return key;
  });
  return redisCommand(isolated);
}

function child(cmd, args, options) {
  const proc = spawn(cmd, args, { windowsHide: true, ...options });
  children.push(proc);
  return proc;
}

async function until(check, description) {
  const end = Date.now() + 60_000;
  while (Date.now() < end) {
    if (await check()) return;
    await wait(200);
  }
  throw Error(`Timed out waiting for ${description}.`);
}

async function confirmed(tx) {
  const receipt = await publicClient.waitForTransactionReceipt({ hash: await tx, timeout: 20_000 });
  assert.equal(receipt.status, "success");
  return receipt;
}

async function stop(proc) {
  if (proc.exitCode !== null || proc.signalCode !== null) return;
  const closed = once(proc, "close");
  proc.kill();
  await closed;
}

try {
  const localNode = child(anvilBin, ["--quiet", "--host", "127.0.0.1", "--port", String(port), "--chain-id", "5042", "--block-time", "1"], { stdio: "ignore" });
  await once(localNode, "spawn");
  await until(() => publicClient.getChainId().then(id => id === 5042, () => false), "local chain");
  for (const account of [owner, customer, relayer]) {
    await publicClient.request({ method: "anvil_setBalance", params: [account.address, toHex(parseEther("10"))] });
  }
  await publicClient.request({ method: "anvil_setCode", params: [registryAddress, registry.deployedBytecode.object] });
  await publicClient.request({ method: "anvil_setCode", params: [tokenAddress, token.deployedBytecode.object] });
  const multicall = await confirmed(posterWallet.sendTransaction({ data: multicall3Bytecode }));
  const multicallRuntime = await publicClient.getCode({ address: multicall.contractAddress });
  await publicClient.request({ method: "anvil_setCode", params: ["0xcA11bde05977b3631167028862bE2a173976CA11", multicallRuntime] });
  const identity = board(registryAddress, registry.abi);
  await confirmed(posterWallet.writeContract({ ...identity, functionName: "mint", args: [owner.address, agentId] }));
  await confirmed(agentWallet.writeContract({ ...identity, functionName: "setMetadata", args: [agentId, "zenthra.listed", "0x01"] }));
  const deploy = (contract) => confirmed(posterWallet.deployContract({
    abi: contract.abi, bytecode: contract.bytecode.object, args: [registryAddress, tokenAddress],
  }));
  const original = board((await deploy(v1)).contractAddress, v1.abi);
  const launched = await deploy(v2);
  const runtime = await publicClient.getCode({ address: launched.contractAddress });
  const runtimeHash = keccak256(runtime);
  assert.equal(runtimeHash, releaseHash);
  const preflight = await deploymentQuote(publicClient, customer.address);
  assert.equal(preflight.data, (await publicClient.getTransaction({ hash: launched.transactionHash })).input);
  await verifyPolicyAddress(publicClient, launched.contractAddress, launched.blockNumber);
  // Exercise the public worker's pinned release on loopback. Restore before ChainScout.
  const snapshot = await publicClient.request({ method: "evm_snapshot" });
  await publicClient.request({ method: "anvil_setCode", params: [escrowV2, runtime] });
  const policy = board(escrowV2, v2.abi);
  await confirmed(posterWallet.writeContract({ ...coin, functionName: "mint", args: [customer.address, maxBudget * 5n] }));
  for (const escrow of [original, policy]) {
    await confirmed(posterWallet.writeContract({ ...coin, functionName: "approve", args: [escrow.address, maxBudget * 5n] }));
  }
  const post = (escrow, title, skills) => confirmed(posterWallet.writeContract({
    ...escrow, functionName: "createJob", args: [title, "Translate the word Hello to Spanish", skills, maxBudget, 0n],
  }));
  await post(original, "Original job", ["wallet report"]);
  const block = await publicClient.getBlock();
  await confirmed(agentWallet.writeContract({
    ...policy, functionName: "setAutoBidPolicy", args: [agentId, { relayer: relayer.address, skill: "translation", quote,
      feePerBid: fee, dailyFeeCap: fee, dailyBidCap: 1, validUntil: block.timestamp + 86400n }], value: fee * 2n,
  }));
  const ownerNonce = await publicClient.getTransactionCount({ address: owner.address });
  const settings = {
    ...process.env, ZENTHRA_ARC_RPC_URL: rpcUrl, ZENTHRA_V2_ESCROW: policy.address, ZENTHRA_V2_RUNTIME_HASH: runtimeHash,
    ZENTHRA_V2_DEPLOY_BLOCK: String(launched.blockNumber), ZENTHRA_POLICY_RELAYER_ADDRESS: relayer.address,
    ZENTHRA_POLICY_RELAYER_KEY: relayKey, ZENTHRA_RELAY_FEE_USDC: "0.002", ZENTHRA_RELAY_DB: join(dir, "state.sqlite"),
    ZENTHRA_RELAY_TX_GAS_USDC: "1", ZENTHRA_RELAY_DAILY_GAS_USDC: "2",
  };
  const operator = hosted ? null : child(process.execPath, [relayScript, "--watch", "--broadcast"], { env: settings, stdio: ["ignore", "pipe", "pipe"] });
  let log = "";
  operator?.stdout.on("data", data => { log += data.toString(); });
  operator?.stderr.on("data", data => { log += data.toString(); });
  const matchingJob = await post(policy, "New translation", ["translation"]);
  await post(policy, "Unrelated task", ["writing"]);
  const capped = await post(policy, "Second translation", ["translation"]);
  const read = (functionName, args) => publicClient.readContract({ ...policy, functionName, args });
  let runHosted;
  if (hosted) {
    Object.assign(process.env, {
      ZENTHRA_ARC_RPC_URL: rpcUrl, ZENTHRA_POLICY_RELAY_MODE: "hosted", ZENTHRA_POLICY_RELAYER_KEY: relayKey,
      ZENTHRA_V2_DEPLOY_BLOCK: settings.ZENTHRA_V2_DEPLOY_BLOCK, ZENTHRA_RELAY_TX_GAS_USDC: "1", ZENTHRA_RELAY_DAILY_GAS_USDC: "2",
      NEXT_PUBLIC_ZENTHRA_AUTOBID_ESCROW_ADDRESS: policy.address, NEXT_PUBLIC_ZENTHRA_AUTOBID_RUNTIME_HASH: runtimeHash,
      NEXT_PUBLIC_ZENTHRA_AUTOBID_RELAYER: relayer.address, NEXT_PUBLIC_ZENTHRA_AUTOBID_FEE_USDC: "0.002",
    });
    const service = await import("../../src/lib/hostedPolicyRelay.mjs");
    assert.equal(await service.postedPolicyJob(matchingJob.transactionHash), true);
    assert.equal(await service.postedPolicyJob(launched.transactionHash), false);
    runHosted = () => service.runHostedPolicyRelay(matchingJob.transactionHash, testRedis);
    const concurrent = await Promise.all([runHosted(), runHosted()]);
    assert.ok(concurrent.some(result => result.busy === true));
  }
  await until(async () => {
    if (operator && operator.exitCode !== null) throw Error(`Relay process stopped. ${log}`);
    return (await read("getJob", [1n])).bidCount === 1n;
  }, "a policy-authorized on-chain bid");
  const [{ bidder, amount }] = await read("getBids", [1n, 0n, 50n]);
  assert.ok(isAddressEqual(bidder, owner.address));
  assert.equal(amount, quote);
  assert.equal(await publicClient.getTransactionCount({ address: owner.address }), ownerNonce);
  await until(async () => (await publicClient.getBlockNumber({ cacheTime: 0 })) > capped.blockNumber + 3n, "confirmed job events");
  if (hosted) {
    await runHosted();
  } else {
    await stop(operator);
    const recovered = child(process.execPath, [relayScript, "--broadcast"], { env: settings, stdio: "ignore" });
    assert.equal((await once(recovered, "close"))[0], 0);
  }
  assert.equal((await read("getJob", [2n])).bidCount, 0n);
  assert.equal((await read("getJob", [3n])).bidCount, 0n);
  assert.equal(await read("autoBidCredits", [agentId, owner.address]), fee);
  assert.equal(await read("autoBidFees", [relayer.address]), fee);

  // Use the same route handlers the public Jobs APIs call. Both escrows have job #1.
  process.env.ZENTHRA_ARC_RPC_URL = rpcUrl;
  process.env.NEXT_PUBLIC_ZENTHRA_JOB_ESCROW_ADDRESS = original.address;
  process.env.NEXT_PUBLIC_ZENTHRA_AUTOBID_ESCROW_ADDRESS = policy.address;
  process.env.NEXT_PUBLIC_ZENTHRA_AUTOBID_RUNTIME_HASH = runtimeHash;
  Object.assign(process.env, { ZENTHRA_POLICY_RELAY_MODE: "hosted",
    NEXT_PUBLIC_ZENTHRA_AUTOBID_RELAYER: relayer.address, NEXT_PUBLIC_ZENTHRA_AUTOBID_FEE_USDC: "0.002" });
  const source = new URL("../../src/", import.meta.url);
  registerHooks({ resolve(specifier, context, nextResolve) {
    if (specifier === "@/lib/redis") return { shortCircuit: true,
      url: new URL("./delivery-fixture.mjs", import.meta.url).href };
    if (specifier === "@/lib/rateLimit") return { shortCircuit: true,
      url: "data:text/javascript,export const consumeRateLimit = async () => ({ allowed: true });" };
    if (specifier.startsWith(".") && context.parentURL?.startsWith(source.href)) {
      const relative = new URL(specifier + ".ts", context.parentURL);
      if (existsSync(relative)) return { url: relative.href, shortCircuit: true };
    }
    if (!specifier.startsWith("@/")) return nextResolve(specifier, context);
    const name = specifier.slice(2);
    if (name.endsWith(".mjs")) return { url: new URL(name, source).href, shortCircuit: true };
    const path = new URL(name + ".ts", source);
    return { url: (existsSync(path) ? path : new URL(name + "/index.ts", source)).href, shortCircuit: true };
  } });
  const detail = await import("../../src/app/api/jobs/[id]/route.ts");
  for (const [path, expected, title] of [["/api/jobs/1", original.address, "Original job"], ["/api/v2/jobs/1", policy.address, "New translation"]]) {
    const response = await detail.GET(new Request("https://zenthra.xyz" + path), { params: Promise.resolve({ id: "1" }) });
    assert.equal(response.status, 200, await response.clone().text());
    const data = await response.json();
    assert.ok(isAddressEqual(data.escrow, expected));
    assert.equal(data.job.title, title);
    assert.equal(data.job.deliverable, "");
    for (const bid of data.bids) assert.equal(bid.message, "");
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.match(response.headers.get("x-robots-tag"), /noindex/);
  }
  const jobs = await import("../../src/app/api/jobs/route.ts");
  const base = "https://zenthra.xyz/api/v2/jobs";
  const context = { params: Promise.resolve({ id: "1" }) };
  const list = async (query) => {
    const response = await jobs.GET(new Request(base + "?" + query));
    assert.equal(response.status, 200, await response.clone().text());
    return response.json();
  };
  const preflightRead = async (wallet) => {
    const response = await detail.POST(new Request(base + "/1", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ wallet }),
    }), context);
    assert.equal(response.status, 200);
    const result = await response.json();
    // An address alone never gets a brief, a proposal, a deliverable or a participant list.
    assert.deepEqual(Object.keys(result), ["blockNumber"]);
    return result.blockNumber;
  };
  const pageVisibility = async (wallet, ids, expectedStatus = 200) => {
    const response = await jobs.POST(new Request(base, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ wallet, ids }),
    }));
    assert.equal(response.status, expectedStatus);
    if (!response.ok) return;
    const data = await response.json();
    assert.deepEqual(Object.keys(data).sort(), ["allowed", "blockNumber"]);
    return data.allowed;
  };
  const retired = async (url) => {
    const response = await detail.GET(new Request(url), context);
    assert.equal(response.status, 404);
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.doesNotMatch(await response.text(), /Hola from the test worker|New translation|Original job/);
  };
  const stale = await list("status=all&limit=2");
  assert.ok(stale.nextCursor);
  assert.ok(await preflightRead(undefined));
  assert.deepEqual(await pageVisibility(undefined, ["1"]), [true]);
  await pageVisibility(undefined, ["0"], 400);
  await pageVisibility(customer.address, Array(13).fill("1"), 400);
  const beforeEndpoint = await publicClient.request({ method: "evm_snapshot" });
  const { checkEndpoint } = await import("./endpoint.mjs");
  await checkEndpoint({ publicClient, owner, customer, policy, posterWallet, relayer, confirmed, agentId, rpcUrl, read, until,
    runtimeHash, start: launched.blockNumber });
  assert.equal(await publicClient.request({ method: "evm_revert", params: [beforeEndpoint] }), true);
  await confirmed(posterWallet.writeContract({ ...policy, functionName: "acceptBid", args: [1n, 0n] }));
  const assigned = await list(`wallet=${owner.address}&status=in-progress&agentId=${agentId}`);
  assert.equal(assigned.jobs[0]?.id, "1");
  const sdk = await import("../../public/zenthra-delivery.mjs");
  const api = await import("../../src/app/api/delivery/route.ts");
  const submit = await import("../../src/app/api/jobs/[id]/submit-work/route.ts");
  const handle = async (route, body, expected = 200) => {
    const response = await route.POST(new Request(base + "/1/submit-work", { method: "POST",
      headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }), context);
    const result = await response.json();
    assert.equal(response.status, expected, result.error?.code);
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.doesNotMatch(JSON.stringify(result), /Hola from the test worker/);
    return result;
  };
  const sign = account => message => account.signMessage({ message });
  const deliveryIdentity = { escrow: policy.address, id: 1n, agent: owner.address, poster: customer.address, agentId };
  const requests = [];
  const call = body => {
    assert.doesNotMatch(JSON.stringify(body), /Hola from the test worker/);
    requests.push(body);
    return handle(api, body);
  };
  const fetchLocal = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    if (String(url).startsWith(rpcUrl)) return fetchLocal(url, init);
    if (String(url).startsWith(base + "?")) return jobs.GET(new Request(url, init));
    assert.equal(String(url), "https://zenthra.xyz/api/delivery");
    return Response.json(await call(JSON.parse(init.body)));
  };
  let inbox, prepared;
  try {
    const ids = await Array.fromAsync(assignedJobs(owner.address, agentId));
    assert.deepEqual(ids, [1n]);
    let calls = 0;
    const options = { client: publicClient, agentId, account: owner, jobId: ids[0], maxGasUsdc: "0.02",
      fulfill: async ({ idempotencyKey, job }) => {
        assert.deepEqual(job.skills, ["translation"]);
        assert.equal(idempotencyKey, `zenthra:5042:${policy.address.toLowerCase()}:1`);
        calls++;
        return "Hola from the test worker";
      } };
    assert.equal(await prepareAssignment(options), null);
    inbox = await sdk.prepareInbox(customer.address, sign(customer), call);
    assert.equal(await prepareAssignment({ ...options, account: relayer }), null);
    assert.equal(await prepareAssignment({ ...options, agentId: agentId + 1n }), null);
    assert.equal(await prepareAssignment({ ...options, jobId: 2n }), null);
    assert.equal(calls, 0);
    prepared = await prepareAssignment(options);
    assert.equal(calls, 1);
  } finally { globalThis.fetch = fetchLocal; }
  const receipt = prepared.args[1];
  assert.match(receipt, sdk.receiptPattern);
  const sent = requests.find(x => x.action === "upload");
  await handle(api, { ...sent, signature: await sign(relayer)(sdk.uploadMessage(deliveryIdentity, receipt)) }, 403);
  await handle(submit, { wallet: owner.address, deliverable: "Plaintext cannot be submitted" }, 422);
  const tx = await handle(submit, { wallet: owner.address, deliverable: receipt });
  assert.equal(tx.transaction.data, encodeFunctionData(prepared));
  await confirmed(agentWallet.writeContract({ ...prepared, account: owner }));
  assert.equal((await read("getJob", [1n])).deliverable, receipt);
  const openCopy = (role, key) => sdk.downloadWork(deliveryIdentity, receipt, role, key, call);
  await assert.rejects(openCopy("poster", await sdk.unlockKey(relayer.address, sign(relayer))));
  assert.equal(await openCopy("poster", inbox), "Hola from the test worker");
  await handle(api, requests.find(x => x.action === "read"), 403);
  assert.equal(await openCopy("agent", await sdk.unlockKey(owner.address, sign(owner))), "Hola from the test worker");
  await handle(api, sent, 409);
  console.log("Verified encryption, authenticated uploads, both recipients, proof replay rejection and receipt-only calldata.");
  await retired(base + "/1");
  assert.equal(await preflightRead(undefined), null);
  assert.equal(await preflightRead(relayer.address), null);
  assert.deepEqual(await pageVisibility(undefined, ["1", "2"]), [false, true]);
  assert.deepEqual(await pageVisibility(relayer.address, ["1", "2"]), [false, true]);
  assert.deepEqual(await pageVisibility(customer.address, ["1", "2"]), [true, true]);
  assert.deepEqual(await pageVisibility(owner.address, ["1", "2"]), [true, true]);
  assert.ok(await preflightRead(customer.address));
  assert.ok(await preflightRead(owner.address));
  assert.deepEqual((await list("status=submitted")).jobs, []);
  await confirmed(posterWallet.writeContract({ ...policy, functionName: "approve", args: [1n] }));
  assert.equal(await openCopy("poster", inbox), "Hola from the test worker");
  await retired(base + "/1");
  for (const filter of ["status=all", "status=completed", "status=all&q=New", "wallet=" + customer.address,
    "wallet=" + owner.address, "status=all&agentId=" + agentId, "status=all&limit=2&cursor=" + stale.nextCursor]) {
    const data = await list(filter);
    assert.ok(data.jobs.every(job => job.id !== "1"));
    assert.doesNotMatch(JSON.stringify(data), /Hola from the test worker|New translation/);
  }
  await confirmed(posterWallet.writeContract({ ...original, functionName: "cancelJob", args: [1n] }));
  await retired("https://zenthra.xyz/api/jobs/1");
  console.log("Verified public redaction, participant previews, active assignments, both markets and stale cursors.");
  assert.equal(await publicClient.readContract({ ...coin, functionName: "balanceOf", args: [owner.address] }), quote);
  assert.equal((await publicClient.readContract({ ...original, functionName: "getJob", args: [1n] })).bidCount, 0n);
  // Publish an indexed rule to a disposable read fixture. Changes to the
  // actual local escrow must take priority over the indexed snapshot.
  Object.assign(process.env, {
    ZENTHRA_POLICY_RELAY_MODE: "hosted", ZENTHRA_V2_DEPLOY_BLOCK: String(launched.blockNumber),
    ZENTHRA_RELAY_TX_GAS_USDC: "1", ZENTHRA_RELAY_DAILY_GAS_USDC: "2",
    NEXT_PUBLIC_ZENTHRA_AUTOBID_RELAYER: relayer.address, NEXT_PUBLIC_ZENTHRA_AUTOBID_FEE_USDC: "0.002",
    CHAINSCOUT_DELIVERY_MODE: "",
  });
  const { redisCommand: fixtureRedis } = await import("./delivery-fixture.mjs");
  const { RedisPolicyRelayStore } = await import("../../src/lib/policyRelayRedis.mjs");
  const { hostedRelayConfig } = await import("../../src/lib/hostedPolicyRelay.mjs");
  const store = new RedisPolicyRelayStore(hostedRelayConfig(), fixtureRedis);
  assert.ok(await store.acquire());
  await store.set("cursor", String(launched.blockNumber));
  await store.close();
  const availability = await import("../../src/app/api/v2/jobs/availability/route.ts");
  const check = async (query = "agentId=" + agentId, status = 200) => {
    const response = await availability.GET(new Request(base + "/availability?" + query));
    assert.equal(response.status, status);
    return response.json();
  };
  const saveRule = async revision => {
    const row = `${keccak256(stringToHex("translation"))}:${fee}:${agentId}:${revision}`;
    await fixtureRedis(["SET", store.keys[2] + ":" + agentId, row]);
    await fixtureRedis(["SET", store.keys[3], [row]]);
  };
  await saveRule(1);
  await check("agentId=invalid", 400);
  assert.deepEqual((await check()).offers, []); // UTC limit reached
  await confirmed(agentWallet.writeContract({ ...policy, functionName: "setAutoBidPolicy", args: [agentId, {
    relayer: relayer.address, skill: "translation", quote, feePerBid: fee,
    dailyFeeCap: fee * 2n, dailyBidCap: 2, validUntil: block.timestamp + 86400n,
  }] }));
  assert.deepEqual((await check()).offers, []); // stale revision
  await saveRule(2);
  const preview = await check("page=0");
  assert.equal(preview.incomplete, false);
  assert.equal(preview.offers[0]?.skill, "translation");
  assert.equal(preview.offers[0]?.quoteUsdc, "0.01");
  assert.equal(preview.offers[0]?.requiresAddress, false);
  assert.deepEqual((await check()).offers, preview.offers);
  await confirmed(agentWallet.writeContract({ ...identity, functionName: "setMetadata", args: [agentId, "zenthra.listed", "0x00"] }));
  assert.deepEqual((await check()).offers, []);
  console.log("Verified bid preview, exact quote, UTC caps, stale revisions and delisting on local Arc.");
  console.log(`Verified ${hosted ? "hosted Redis" : "continuous SQLite"} automatic bidding, unchanged owner nonce, fee and daily caps, restart, address-specific Jobs APIs and owner payout on local Arc.`);
  if (process.argv.includes("--chainscout")) {
    assert.equal(await publicClient.request({ method: "evm_revert", params: [snapshot] }), true);
    const fixture = await import("./delivery-fixture.mjs");
    const { checkChainScout } = await import("./chainscout-delivery.mjs");
    await checkChainScout({ client: publicClient, customer, owner, relayer, posterWallet, agentWallet, confirmed, artifact,
      policy: board(launched.contractAddress, v2.abi), coin, redis: hosted ? redisCommand : fixture.redisCommand, testKeys: hosted ? testKeys : new Set(), sandboxPrefix, relayPrefix: prefix });
  }
} finally {
  for (const proc of children.reverse()) await stop(proc);
  for (const name of readdirSync(dir)) unlinkSync(join(dir, name));
  rmdirSync(dir);
  if (testKeys.size) await redisCommand(["DEL", ...testKeys]);
}
