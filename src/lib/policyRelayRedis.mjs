import { randomUUID } from "node:crypto";
import { isAddressEqual, keccak256, stringToHex } from "viem";

// Every durable write, including the signed transaction journal, checks the same
// lease inside Redis. A delayed invocation cannot overwrite a replacement worker.
const fence = 'if redis.call("GET", KEYS[1]) ~= ARGV[1] then return 0 end\n';
const commit = `${fence}redis.call("HSET", KEYS[2], unpack(ARGV, 2)); return 1`;
const updatePolicy = `${fence}
local prior = redis.call("HGET", KEYS[3], ARGV[3])
if prior then redis.call("ZREM", KEYS[4], prior) end
if ARGV[4] ~= "" then
  redis.call("ZADD", KEYS[4], 0, ARGV[4]); redis.call("HSET", KEYS[3], ARGV[3], ARGV[4])
else redis.call("HDEL", KEYS[3], ARGV[3]) end
redis.call("HSET", KEYS[2], "cursor", ARGV[2]); return 1`;
const release = `${fence}return redis.call("DEL", KEYS[1])`;

// Persist the assignment and log cursor atomically. Endpoint HTTP calls happen
// outside the bidding lease. All keys share the existing Redis cluster slot.
const accepted = `${fence}
if redis.call("EXISTS", KEYS[3]) == 1 then
  redis.call("ZADD", KEYS[4], "NX", 0, ARGV[3])
end
redis.call("HSET", KEYS[2], "cursor", ARGV[2]); return 1`;

export const executionPrefix = relayer => `zenthra:{policy-relay:5042:${relayer.toLowerCase()}}:execute:v1:`;
export const assignmentMember = log => [log.args.agentId, log.args.jobId, log.blockNumber].join(":");

export class RedisPolicyRelayStore {
  trackAssignments = true;
  constructor(config, command) {
    const prefix = `zenthra:{policy-relay:5042:${config.relayer.toLowerCase()}}`;
    this.keys = [prefix + ":lease", prefix + ":state", prefix + ":policies", prefix + ":matches"];
    this.scope = [config.address, config.runtimeHash, config.start].join(":");
    this.command = command;
    this.lease = randomUUID();
  }
  async acquire() {
    if (await this.command(["SET", this.keys[0], this.lease, "NX", "EX", 75]) !== "OK") return false;
    try {
      const scope = await this.get("scope");
      if (scope && scope !== this.scope) throw Error("The relay wallet is already bound to a different escrow release.");
      if (!scope) await this.set("scope", this.scope);
      return true;
    } catch (error) { await this.close(); throw error; }
  }
  async close() { await this.command(["EVAL", release, 1, this.keys[0], this.lease]); }
  get(key) { return this.command(["HGET", this.keys[1], key]); }
  // Read-only. Preview requests never take the relay lease or advance its cursor.
  async policyRows(offset, limit, id) {
    if (id !== undefined) {
      const row = await this.command(["HGET", this.keys[2], id]);
      return row ? [row] : [];
    }
    return this.command(["ZRANGE", this.keys[3], offset, offset + limit - 1]);
  }
  async write(script, keys, args) {
    const ok = await this.command(["EVAL", script, keys.length, ...keys, this.lease, ...args]);
    if (ok !== 1) throw Error("The automatic bidding worker lost its lease.");
  }
  set(...entries) { return this.write(commit, this.keys.slice(0, 2), entries); }
  async cursor(start) {
    const [block, index] = (await this.get("cursor") ?? String(start - 1n)).split(":");
    return { block: BigInt(block), index: index === undefined ? null : Number(index) };
  }
  async finishEvent(log, relayer) {
    const cursor = `${log.blockNumber}:${log.logIndex}`;
    if (log.eventName === "BidAccepted") {
      const prefix = executionPrefix(relayer);
      return this.write(accepted, [...this.keys.slice(0, 2), prefix + "binding:" + log.args.agentId, prefix + "queue"],
        [cursor, assignmentMember(log)]);
    }
    if (log.eventName === "JobCreated") return this.set("cursor", cursor);
    const { agentId, revision, relayer: allowed, skillHash, feePerBid } = log.args;
    const row = allowed && isAddressEqual(allowed, relayer) ? `${skillHash}:${feePerBid}:${agentId}:${revision}` : "";
    await this.write(updatePolicy, this.keys, [cursor, String(agentId), row]);
  }
  async matching(skills, fee) {
    const tags = Array.from(new Set(skills), skill => `${keccak256(stringToHex(skill))}:${fee}:`);
    const lists = await Promise.all(tags.map(prefix => this.command(["ZRANGEBYLEX", this.keys[3], `[${prefix}`, `[${prefix}~`])));
    return lists.flat().map(row => {
      const [, , agent, revision] = row.split(":");
      return { agent, revision };
    }).sort((left, right) => left.agent < right.agent ? -1 : left.agent > right.agent ? 1 : 0);
  }
  async reserve(raw, maximumFee, maximumDaily, day) {
    const [pending, lastDay, reserved] = await this.command(["HMGET", this.keys[1], "pending", "day", "reserved"]);
    if (pending) throw Error("A relay transaction is still pending.");
    const spent = day === lastDay ? BigInt(reserved || 0) : 0n;
    if (spent + maximumFee > maximumDaily) return false;
    // Compute 18-decimal native amounts using BigInt. Lua numbers lose precision here.
    await this.set("pending", raw, "day", day, "reserved", String(spent + maximumFee));
    return true;
  }
}
