import { randomUUID } from "node:crypto";
import { isAddressEqual } from "viem";
import { identityRegistryAbi } from "../../config/abis/identityRegistry.ts";
import { zenthraJobEscrowAbi } from "../../config/abis/zenthraJobEscrow.ts";
import { hostedRelayClient, hostedRelayConfig, hostedRelayEnabled, hostedRelaySigner } from "../hostedPolicyRelay.mjs";
import { checkDeployment, confirmPending, sendBudgetedCall } from "../policyBidRelay.mjs";
import { RedisPolicyRelayStore } from "../policyRelayRedis.mjs";
import { redisCommand } from "../redis.ts";
import { chainScoutAccountAbi, chainScoutBoard, readChainScoutAccount } from "./account.ts";
import { activeEnrollment, deliveryController, registryAddress } from "./enrollment.mjs";
import { formatReport, reportTarget } from "./report.ts";
import { scanWallet } from "./scan.ts";
import { loadEnvelope, readInbox, storeEnvelope } from "../deliveryStore.ts";
import { sealWork, unlockKey } from "../../../public/zenthra-delivery.mjs";

const release = 'if redis.call("GET",KEYS[1]) == ARGV[1] then return redis.call("DEL",KEYS[1]) end return 0';
const pageSize = 12n;

export async function runChainScoutDelivery(jobHint, options = {}) {
  const controller = options.controller ?? deliveryController();
  if (!controller || (!options.config && !hostedRelayEnabled())) return { state: "disabled" };
  const command = options.command ?? redisCommand;
  const binding = await activeEnrollment(controller, command);
  if (!binding) return { state: "awaiting-registration" };
  const config = options.config ?? hostedRelayConfig();
  if (!isAddressEqual(config.address, chainScoutBoard)) throw Error("Unexpected ChainScout escrow.");
  const client = options.client ?? hostedRelayClient(config);
  const key = "zenthra:5042:chainscout:delivery:" + binding.account.toLowerCase();
  const lease = randomUUID();
  if (await command(["SET", key + ":lease", lease, "NX", "EX", 75]) !== "OK") return { state: "busy" };
  try {
    await checkDeployment(client, config);
    const height = await client.getBlockNumber({ cacheTime: 0 });
    const block = await client.getBlock({ blockNumber: height - 2n });
    const account = await readChainScoutAccount(client, binding.account, block.number);
    if (!account || String(account.agentId) !== binding.agentId || !isAddressEqual(account.controller, controller)
      || !isAddressEqual(account.reporter, config.relayer)) return { state: "paused" };
    const owner = await client.readContract({ address: registryAddress, abi: identityRegistryAbi, functionName: "ownerOf",
      args: [account.agentId], blockNumber: block.number });
    if (!isAddressEqual(owner, binding.account)) return { state: "paused" };

    const board = { address: config.address, abi: zenthraJobEscrowAbi };
    const read = (functionName, args, at = block.number) => client.readContract({ ...board, functionName, args, blockNumber: at });
    let ids;
    let edge = 0n;
    if (jobHint !== undefined) {
      ids = [BigInt(jobHint)];
    } else {
      const count = await read("walletJobCount", [binding.account]);
      if (!count) return { state: "idle" };
      const saved = BigInt(await command(["GET", key + ":cursor"]) ?? "0");
      edge = saved > 0n && saved < count ? saved : count;
      ids = await read("getWalletJobIds", [binding.account, count - edge, edge < pageSize ? edge : pageSize]);
    }
    const jobs = await Promise.all(ids.map(id => read("getJob", [id])));
    for (let i = 0; i < jobs.length; i++) {
      const job = jobs[i], id = ids[i];
      if (job.status !== 1 || job.agentId !== account.agentId || !isAddressEqual(job.agent, binding.account)) continue;
      const target = reportTarget(job);
      if (!target) continue;
      const [due] = await read("getJobTiming", [id]);
      if (due <= block.timestamp) continue;
      if (jobHint === undefined) await command(["SET", key + ":cursor", String(edge - BigInt(i + 1))]);
      const identity = { id, escrow: board.address, poster: job.poster, agent: job.agent, agentId: job.agentId };
      const inbox = await readInbox(command, job.poster);
      if (!inbox) continue; // External acceptances wait for setup. Never submit plaintext.
      const cacheKey = key + ":encrypted-retry:" + id;
      let receipt = await command(["GET", cacheKey]);
      if (!receipt) {
        const scan = await (options.scan ?? scanWallet)(target);
        if (scan.address.toLowerCase() !== target) throw Error("The report target changed.");
        const report = formatReport(scan);
        if (!report) return { state: "awaiting-data", jobId: String(id) };
        // A controller with a registered inbox receives the agent copy. Otherwise
        // the selected agent's existing reporter can open it without owner intervention.
        const ownerInbox = await readInbox(command, controller);
        const reporter = options.signer ?? hostedRelaySigner(config);
        const agentKey = ownerInbox?.key ?? (await unlockKey(reporter.address,
          message => reporter.signMessage({ message }), "ChainScout agent " + binding.account.toLowerCase())).key;
        const sealed = await sealWork(identity, report, inbox.key, agentKey);
        const saved = await storeEnvelope(command, identity, sealed.envelope);
        await command(["SET", cacheKey, saved, "EX", Number(due - block.timestamp), "NX"]);
        receipt = await command(["GET", cacheKey]);
      }
      if (typeof receipt !== "string" || !await loadEnvelope(command, identity, receipt)) {
        throw Error("The encrypted report could not be verified.");
      }
      // Take the shared gas wallet lease only after the report is ready.
      const store = new RedisPolicyRelayStore(config, command);
      if (!await store.acquire()) return { state: "busy" };
      try {
        await confirmPending(client, store, config.receiptTimeout);
        const current = await client.readContract({ ...board, functionName: "getJob", args: [id] });
        if (current.status !== 1 || current.agentId !== account.agentId || !isAddressEqual(current.agent, binding.account)) return { state: "settled" };
        const signer = options.signer ?? hostedRelaySigner(config);
        if (!isAddressEqual(signer.address, config.relayer)) throw Error("Unexpected ChainScout reporter.");
        const call = { account: signer.address, address: binding.account, abi: chainScoutAccountAbi, functionName: "submitReport", args: [id, receipt] };
        await client.simulateContract(call);
        const state = await sendBudgetedCall(client, config, store, signer, call);
        // After confirmation the retry pointer is unnecessary. Its TTL covers interrupted cleanup.
        if (state === "confirmed") await command(["DEL", cacheKey]).catch(() => {});
        return { state, jobId: String(id) };
      } finally {
        await store.close();
      }
    }
    if (jobHint === undefined) await command(["SET", key + ":cursor", String(edge - BigInt(ids.length))]);
    return { state: "idle" };
  } finally {
    await command(["EVAL", release, 1, key + ":lease", lease]);
  }
}
