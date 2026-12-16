import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import { createPublicClient, http, isAddressEqual, keccak256, stringToHex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { arcMainnet } from "../src/config/chains.ts";
import { checkDeployment, confirmPending, readRelayConfig, scanRange, tryBid } from "../src/lib/policyBidRelay.mjs";
export { readRelayConfig, scanRange } from "../src/lib/policyBidRelay.mjs";

// Policy changes and event offsets commit together. An independent SQLite write
// lock protects a dedicated signer from concurrent instances using this file.
export class RelayStore {
  constructor(config) {
    const file = config.dbFile;
    this.lock = new DatabaseSync(file === ":memory:" ? file : file + ".lock");
    try {
      this.lock.exec("BEGIN IMMEDIATE");
      this.db = new DatabaseSync(file);
      this.db.exec(`PRAGMA synchronous=FULL;
        CREATE TABLE IF NOT EXISTS state (k TEXT PRIMARY KEY, v TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS policies (agent TEXT PRIMARY KEY, revision TEXT NOT NULL, skill TEXT NOT NULL, fee TEXT NOT NULL);
        CREATE INDEX IF NOT EXISTS policy_skill ON policies(skill);`);
      const scope = [arcMainnet.id, config.address, config.runtimeHash, config.start, config.relayer].join(":");
      const prior = this.get("scope");
      if (prior && prior !== scope) throw Error("This relay database belongs to another deployment or signer.");
      this.set("scope", scope);
    } catch (cause) {
      this.db?.close();
      this.lock.close();
      throw cause;
    }
  }
  get(k) { return this.db.prepare("SELECT v FROM state WHERE k=?").get(k)?.v; }
  set(k, v) { this.db.prepare("INSERT OR REPLACE INTO state(k,v) VALUES(?,?)").run(k, v); }
  transaction(work) {
    this.db.exec("BEGIN IMMEDIATE");
    try { work(); this.db.exec("COMMIT"); }
    catch (cause) { this.db.exec("ROLLBACK"); throw cause; }
  }
  cursor(start) {
    const [block, index] = (this.get("cursor") ?? String(start - 1n)).split(":");
    return { block: BigInt(block), index: index === undefined ? null : Number(index) };
  }
  finishEvent(log, relayer) {
    this.transaction(() => {
      if (log.eventName !== "JobCreated") {
        const { agentId, relayer: permitted, revision, skillHash, feePerBid } = log.args;
        if (permitted && isAddressEqual(relayer, permitted)) {
          this.db.prepare("INSERT OR REPLACE INTO policies(agent,revision,skill,fee) VALUES(?,?,?,?)")
            .run(String(agentId), String(revision), skillHash, String(feePerBid));
        } else {
          this.db.prepare("DELETE FROM policies WHERE agent=?").run(String(agentId));
        }
      }
      this.set("cursor", `${log.blockNumber}:${log.logIndex}`);
    });
  }
  matching(skills, fee) {
    const tags = [...new Set(skills.map(skill => keccak256(stringToHex(skill))))];
    if (!tags.length) return [];
    return this.db.prepare(`SELECT agent,revision FROM policies WHERE fee=? AND skill IN (${tags.map(() => "?").join(",")}) ORDER BY agent`).all(String(fee), ...tags);
  }
  reserve(raw, maximumFee, maximumDaily, day) {
    let reserved = false;
    this.transaction(() => {
      if (this.get("pending")) throw Error("Confirm the previous relay transaction first.");
      const spent = this.get("day") === day ? BigInt(this.get("reserved") ?? 0) : 0n;
      if (spent + maximumFee > maximumDaily) return;
      this.set("pending", raw);
      this.set("day", day);
      this.set("reserved", String(spent + maximumFee));
      reserved = true;
    });
    return reserved;
  }
  close() { this.db.close(); this.lock.close(); }
}

async function main() {
  const flags = process.argv.slice(2);
  if (flags.includes("--help")) {
    console.log(`node scripts/relay-policy-bids.mjs [--watch] [--broadcast]
Set ZENTHRA_V2_ESCROW, ZENTHRA_V2_RUNTIME_HASH, ZENTHRA_V2_DEPLOY_BLOCK, ZENTHRA_RELAY_FEE_USDC and ZENTHRA_POLICY_RELAYER_ADDRESS.
Broadcast additionally requires ZENTHRA_POLICY_RELAYER_KEY, ZENTHRA_RELAY_DB (local SQLite file),
ZENTHRA_RELAY_TX_GAS_USDC and ZENTHRA_RELAY_DAILY_GAS_USDC. Use one dedicated relay wallet and database.
Dry runs use memory. Watch polls every two seconds. Pending broadcasts resume from the same signed bytes.`);
    return;
  }
  if (flags.some(flag => !["--watch", "--broadcast"].includes(flag))) throw Error("Unknown relay option.");
  const broadcast = flags.includes("--broadcast");
  const config = readRelayConfig(process.env, broadcast);
  const account = broadcast ? privateKeyToAccount(process.env.ZENTHRA_POLICY_RELAYER_KEY ?? "") : null;
  if (account && !isAddressEqual(account.address, config.relayer)) throw Error("The configured relay wallet does not match.");
  const client = createPublicClient({ chain: arcMainnet, transport: http(config.rpc, { timeout: 8000, retryCount: 0 }) });
  await checkDeployment(client, config);
  const store = new RelayStore(config);
  try {
    if (account) await confirmPending(client, store);
    do {
      const more = await scanRange(client, config, store, (jobId, agent, revision) =>
        tryBid(client, config, store, account, jobId, agent, revision));
      if (more) continue;
      if (!flags.includes("--watch")) break;
      await delay(2_000);
    } while (true);
  } finally { store.close(); }
}

if (import.meta.main) {
  main().catch(() => {
    console.error("Policy relay stopped. Check the RPC, pinned V2 deployment, signing configuration and state database before restarting. Use --help for settings.");
    process.exitCode = 1;
  });
}
