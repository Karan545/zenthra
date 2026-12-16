import assert from "node:assert/strict";

// Disposable KV for local Anvil runs. Only implement commands the delivery and
// wallet-lease paths actually issue. The hosted suite also exercises real Redis.
const db = new Map();
export const isRedisConfigured = () => true;
export async function redisCommand([op, key, ...args]) {
  if (op === "GET") return db.get(key) ?? null;
  if (op === "GETDEL") {
    const data = db.get(key) ?? null;
    db.delete(key);
    return data;
  }
  if (op === "ZADD") {
    const queue = db.get(key) ?? new Map();
    if (args.includes("NX") && queue.has(args.at(-1))) return 0;
    queue.set(args.at(-1), Number(args.at(-2)));
    db.set(key, queue);
    return 1;
  }
  if (op === "ZREM") return Number(db.get(key)?.delete(args[0]));
  if (op === "ZRANGEBYSCORE") return [...(db.get(key) ?? [])].filter(([, t]) => t <= args[1]).map(([id]) => id);
  if (op === "ZRANGE") return db.get(key).slice(args[0], args[1] + 1);
  if (op === "DEL") return Number(db.delete(key));
  if (op === "SET") {
    if (args.includes("NX") && db.has(key)) return null;
    assert.doesNotMatch(String(args[0]), /completed wallet report|Ethereum 17|ChainScout wallet report/i);
    db.set(key, args[0]); return "OK";
  }
  if (op === "HGET") return db.get(key + ":" + args[0]) ?? null;
  if (op === "HMGET") return args.map(field => db.get(key + ":" + field) ?? null);
  if (op === "EVAL") {
    const script = key;
    const [count, lease, ...rest] = args;
    if (script.includes("local current")) {
      if ((db.get(lease) ?? "") !== rest[0]) return 0;
      if (rest[1]) db.set(lease, rest[1]); else db.delete(lease);
      return 1;
    }
    if (script.includes("local score")) {
      const queue = db.get(lease);
      if (!queue?.has(rest[0]) || queue.get(rest[0]) > rest[1]) return 0;
      queue.set(rest[0], rest[2]);
      return 1;
    }
    if (script.includes("local n =")) {
      db.set(lease, Number(db.get(lease) || 0) + 1);
      return db.get(lease);
    }
    if (script.includes('redis.call("ZADD"') && script.includes('redis.call("EXISTS"')) {
      assert.equal(count, 4);
      const [state, binding, queue, token, cursor, member] = rest;
      if (db.get(lease) !== token) return 0;
      if (db.has(binding)) await redisCommand(["ZADD", queue, "NX", 0, member]);
      db.set(state + ":cursor", cursor);
      return 1;
    }
    if (script.includes("redis.call('DEL',KEYS[1])")) return Number(db.delete(lease));
    const [token, ...fields] = rest.slice(count - 1);
    if (db.get(lease) !== token) return 0;
    if (script.includes('redis.call("DEL"')) return Number(db.delete(lease));
    assert.equal(count, 2);
    assert.ok(script.includes('redis.call("HSET"'));
    for (let i = 0; i < fields.length; i += 2) db.set(rest[0] + ":" + fields[i], fields[i + 1]);
    return 1;
  }
  throw Error("Unexpected fixture operation " + op);
}
