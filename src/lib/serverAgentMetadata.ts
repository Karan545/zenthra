import { Resolver } from "node:dns/promises";
import { createHash } from "node:crypto";
import registration from "../../public/chainscout/agent.json";
import { advertisedPrice, isDemoIdentity, localRegistration } from "@/lib/profileDisplay";
import { redisCommand } from "@/lib/redis";
import { request } from "node:https";
import { isIP } from "node:net";
import { normalizeAgentMetadata, parseAgentDataUri, resolveUri } from "@/lib/agentMetadata";
import { workTargetFromRegistration } from "@/lib/agentWork";
import type { DirectoryIdentity } from "@/lib/directoryServer";
import type { Agent, AgentMetadata } from "@/types/agent";

const MAX_METADATA_BYTES = 96_000;
const resolver = new Resolver({ timeout: 1_300, tries: 1 });

function isPublicIPv4(address: string): boolean {
  if (isIP(address) !== 4) return false;
  const [a, b, c] = address.split(".").map(Number);
  return a > 0 && a < 224 && a !== 10 && a !== 127 && !(a === 100 && b >= 64 && b <= 127) &&
    !(a === 169 && b === 254) && !(a === 172 && b >= 16 && b <= 31) &&
    !(a === 192 && (b === 168 || (b === 0 && (c === 0 || c === 2)) || (b === 88 && c === 99))) &&
    !(a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) && !(a === 203 && b === 0 && c === 113);
}

async function readRemote(uri: string): Promise<unknown> {
  const url = new URL(resolveUri(uri) ?? "");
  if (url.protocol !== "https:" || url.username || url.password || url.port) return null;
  const hostname = url.hostname;
  if (isIP(hostname) === 6 || hostname.startsWith("[") || !hostname.includes(".")) return null;
  const addresses = isIP(hostname) === 4 ? [hostname] : await resolver.resolve4(hostname);
  if (!addresses.length || !addresses.every(isPublicIPv4)) return null;

  return new Promise((resolve, reject) => {
    // Pin DNS to the checked public address and accept only a direct HTTPS response.
    const outbound = request(url, {
      headers: { Accept: "application/json" }, family: 4, agent: false,
      lookup: (_name, _options, callback) => callback(null, addresses[0], 4),
      signal: AbortSignal.timeout(3_000),
    }, async (response) => {
      if (response.statusCode !== 200 || Number(response.headers["content-length"]) > MAX_METADATA_BYTES) {
        response.resume();
        resolve(null);
        return;
      }
      try {
        const chunks: Buffer[] = [];
        let size = 0;
        for await (const chunk of response) {
          size += chunk.length;
          if (size > MAX_METADATA_BYTES) {
            resolve(null);
            return;
          }
          chunks.push(chunk);
        }
        resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
      } catch {
        resolve(null);
      }
    });
    outbound.on("error", reject);
    outbound.end();
  });
}

// A profile can move to another owner or point at a new file. Never reuse a
// previous snapshot across either change, or cache payment/endpoint information.
async function remoteProfile(row: DirectoryIdentity, uri: string) {
  const key = "directory:profile:v1:" + createHash("sha256")
    .update(JSON.stringify([row.id, row.owner.toLowerCase(), uri])).digest("hex");
  const parsed = await readRemote(uri).catch(() => null);
  if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
    const { name, description, capabilities, categories } = normalizeAgentMetadata(parsed);
    if (name || description) {
      const summary = JSON.stringify({ name, description, capabilities, categories });
      await redisCommand(["SET", key, summary, "EX", 86400], 700).catch(() => null);
    } else {
      await redisCommand(["DEL", key], 700).catch(() => null);
    }
    return { parsed, stale: false };
  }
  const snapshot = await redisCommand<string | null>(["GET", key], 700).catch(() => null);
  if (snapshot) {
    try {
      const { name, description, capabilities, categories } = JSON.parse(snapshot);
      return { parsed: { name, description, capabilities, categories }, stale: true };
    } catch { /* A damaged cache entry cannot block the on-chain profile. */ }
  }
  return { parsed: null, stale: false };
}

export async function readAgentMetadata(row: DirectoryIdentity): Promise<Agent> {
  const uri = row.tokenURI.trim();
  const { parsed, stale } = !uri || uri.length > MAX_METADATA_BYTES ? { parsed: null, stale: false }
    : uri === localRegistration ? { parsed: registration, stale: false }
    : uri.startsWith("data:") ? { parsed: parseAgentDataUri(uri), stale: false }
    : await remoteProfile(row, uri);
  const raw = parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as AgentMetadata : {};
  const display = normalizeAgentMetadata(raw);
  const work = workTargetFromRegistration(raw);
  return {
    id: row.id,
    name: display.name || `Agent #${row.id}`,
    metadataStatus: stale ? "stale" : uri && !parsed ? "unavailable" : undefined,
    testAgent: isDemoIdentity(row.id, row.owner),
    description: display.description || "No description provided.",
    image: display.image && /^(https:\/\/|data:image\/(?:png|jpeg|webp|gif);base64,)/i.test(display.image) ? display.image : undefined,
    capabilities: display.capabilities,
    categories: display.categories,
    reputation: 0,
    pricePerTask: advertisedPrice(raw, display.price),
    owner: row.owner,
    x402Endpoint: work ? "onchain" : undefined,
    isOnChain: true,
    isListedOnZenthra: row.isListed,
    listingBlock: row.listingBlock,
  };
}
