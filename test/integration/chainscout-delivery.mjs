import assert from "node:assert/strict";
import { unlockKey, registrationMessage, openWork, receiptPattern } from "../../public/zenthra-delivery.mjs";
import { inboxKey, loadEnvelope } from "../../src/lib/deliveryStore.ts";
import { encodeFunctionData, isAddressEqual, keccak256, parseEther } from "viem";
import { chainScoutAccountAbi, chainScoutBoard } from "../../src/lib/chainscout/account.ts";
import build from "../../src/lib/chainscout/account-build.json" with { type: "json" };
import { enrollReceipt, registryAddress } from "../../src/lib/chainscout/enrollment.mjs";
import { runChainScoutDelivery } from "../../src/lib/chainscout/delivery.mjs";
import { tryBid } from "../../src/lib/policyBidRelay.mjs";
import { RedisPolicyRelayStore } from "../../src/lib/policyRelayRedis.mjs";

export async function checkChainScout({ client, customer, owner, relayer, posterWallet, agentWallet, confirmed,
  artifact, policy, coin, redis, testKeys, sandboxPrefix, relayPrefix }) {
  assert.equal(new URL(client.chain.rpcUrls.default.http[0]).hostname, "127.0.0.1");
  const stub = artifact("ChainScoutAccount.t.sol/ChainScoutTestRegistry.json");
  await client.request({ method: "anvil_setCode", params: [registryAddress, stub.deployedBytecode.object] });
  const runtime = await client.getCode({ address: policy.address });
  await client.request({ method: "anvil_setCode", params: [chainScoutBoard, runtime] });
  const board = { ...policy, address: chainScoutBoard };
  const registered = await confirmed(agentWallet.deployContract({ abi: chainScoutAccountAbi, bytecode: build.bytecode, args: [relayer.address] }));
  const address = registered.contractAddress;
  const allowed = ["zenthra:5042:inbox:1:", "zenthra:5042:work:", relayPrefix + ":", "zenthra:5042:chainscout:account:" + owner.address.toLowerCase(),
    "zenthra:5042:chainscout:delivery:" + address.toLowerCase() + ":"];
  const command = (args) => {
    const keys = args[0] === "EVAL" ? args.slice(3, 3 + args[2]) : [args[1]];
    assert.ok(keys.length && keys.every(k => allowed.some(p => k.startsWith(p))));
    return redis(args.map(v => {
      if (!keys.includes(v)) return v;
      const k = sandboxPrefix + ":chainscout:" + v;
      testKeys.add(k); return k;
    }));
  };
  assert.equal(await enrollReceipt(client, registered, customer.address, relayer.address, command), null);
  const binding = await enrollReceipt(client, registered, owner.address, relayer.address, command);
  assert.ok(isAddressEqual(binding.account, address));
  assert.deepEqual(await enrollReceipt(client, registered, owner.address, relayer.address, command), binding);
  const id = BigInt(binding.agentId);
  const block = await client.getBlock();
  const fee = parseEther("0.01"), quote = 10000n, budget = 20000n;
  await confirmed(agentWallet.writeContract({ address, abi: chainScoutAccountAbi, functionName: "execute", value: fee * 2n,
    args: [board.address, fee * 2n, encodeFunctionData({ ...board, functionName: "setAutoBidPolicy", args: [id, {
      relayer: relayer.address, skill: "wallet report", quote, feePerBid: fee, dailyFeeCap: fee * 2n, dailyBidCap: 2,
      validUntil: block.timestamp + 86400n,
    }] })] }));
  const ownerNonce = await client.getTransactionCount({ address: owner.address });
  await confirmed(posterWallet.writeContract({ ...coin, functionName: "mint", args: [customer.address, budget * 2n] }));
  await confirmed(posterWallet.writeContract({ ...coin, functionName: "approve", args: [board.address, budget * 2n] }));
  const target = customer.address.toLowerCase();
  for (const description of [target + " and " + owner.address, target]) {
    await confirmed(posterWallet.writeContract({ ...board, functionName: "createJob", args: ["Wallet activity report", description, ["wallet report"], budget, 0n] }));
  }
  const config = { address: board.address, relayer: relayer.address, start: 1n, runtimeHash: keccak256(runtime),
    maxTx: parseEther("0.02"), maxDay: parseEther("0.10"), receiptTimeout: 10_000 };
  const store = new RedisPolicyRelayStore(config, command);
  assert.ok(await store.acquire());
  try {
    for (const job of [1n, 2n]) await tryBid(client, config, store, relayer, job, String(id), "1", binding);
  } finally { await store.close(); }
  const getJob = jobId => client.readContract({ ...board, functionName: "getJob", args: [jobId] });
  assert.equal((await getJob(1n)).bidCount, 0n);
  assert.equal((await getJob(2n)).bidCount, 1n);
  const mine = () => client.request({ method: "anvil_mine", params: [3] });
  let scans = 0;
  const scan = async (addressToScan) => {
    assert.equal(addressToScan, target); scans++;
    return { address: target, scannedAt: "2026-12-11T12:00:00.000Z", flags: [], oldest: null, dexVolumeUsd: null,
      chains: [{label:"Ethereum", transactions: 17, outgoing: 9, nativeBalance: 1, firstSeen: null, securityChecked: true}] };
  };
  const options = { client, config, controller: owner.address, command, signer: relayer, scan };
  await mine();
  assert.equal((await runChainScoutDelivery(undefined, options)).state, "idle");
  assert.equal(scans, 0);
  await confirmed(posterWallet.writeContract({ ...board, functionName: "acceptBid", args: [2n, 0n] }));
  await mine();
  assert.equal((await runChainScoutDelivery(2n, options)).state, "idle");
  assert.equal(scans, 0);
  const inbox = await unlockKey(customer.address, message => customer.signMessage({ message }));
  const signature = await customer.signMessage({ message: registrationMessage(customer.address, inbox.key) });
  await command(["SET", inboxKey(customer.address), JSON.stringify({ key: inbox.key, signature })]);
  const dryData = await runChainScoutDelivery(2n, { ...options, scan: async () => ({ address: target, chains: [] }) });
  assert.equal(dryData.state, "awaiting-data");
  assert.equal((await getJob(2n)).status, 1);
  const capped = await runChainScoutDelivery(2n, { ...options, config: { ...config, maxDay: 1n } });
  assert.equal(capped.state, "daily-gas-limit");
  const results = await Promise.all([runChainScoutDelivery(undefined, options), runChainScoutDelivery(2n, options)]);
  assert.ok(results.some(x => x.state === "confirmed"));
  assert.ok(results.some(x => x.state === "busy"));
  assert.equal(scans, 1);
  const submitted = await getJob(2n);
  assert.equal(submitted.status, 2);
  assert.match(submitted.deliverable, receiptPattern);
  const job = { escrow: board.address, poster: customer.address, agent: address, agentId: id, id: 2n };
  const envelope = await loadEnvelope(command, job, submitted.deliverable);
  assert.doesNotMatch(JSON.stringify(envelope), /Ethereum 17|ChainScout wallet report/);
  const work = await openWork(job, submitted.deliverable, envelope, "poster", inbox);
  assert.ok(work.includes(target) && work.includes("Ethereum 17"));
  const agentKey = await unlockKey(relayer.address, message => relayer.signMessage({ message }), "ChainScout agent " + address.toLowerCase());
  assert.equal(await openWork(job, submitted.deliverable, envelope, "agent", agentKey), work);
  await assert.rejects(openWork(job, submitted.deliverable, envelope, "poster", agentKey));
  await mine();
  assert.equal((await runChainScoutDelivery(2n, options)).state, "idle");
  assert.equal(await client.getTransactionCount({ address: owner.address }), ownerNonce);
  const before = await client.readContract({ ...coin, functionName: "balanceOf", args: [owner.address] });
  await confirmed(posterWallet.writeContract({ ...board, functionName: "approve", args: [2n] }));
  await confirmed(posterWallet.writeContract({ address, abi: chainScoutAccountAbi, functionName: "collectEarnings" }));
  assert.equal(await client.readContract({ ...coin, functionName: "balanceOf", args: [owner.address] }), before + quote);
  console.log("ChainScout registered, filtered an ambiguous job, bid, detected acceptance, generated one report, retried under the shared gas cap, submitted once, and paid its controller on local Arc.");
}
