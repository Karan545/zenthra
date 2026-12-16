import type { AgentMetadata, AgentStatus } from "@/types/agent";

const IPFS_GATEWAY = "https://ipfs.io/ipfs/";
const ARWEAVE_GATEWAY = "https://arweave.net/";

function stringValue(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function traitValue(value: unknown): string {
  return typeof value === "number" || typeof value === "boolean" ? String(value) : stringValue(value);
}

function asMetadata(value: unknown): AgentMetadata {
  return value && typeof value === "object" && !Array.isArray(value) ? value as AgentMetadata : {};
}

/** Turn ipfs:// / ar:// / relative URIs into browser-fetchable URLs. */
export function resolveUri(uri: string | undefined | null): string | undefined {
  if (!uri) return undefined;
  const trimmed = stringValue(uri);
  if (!trimmed) return undefined;

  if (trimmed.startsWith("ipfs://")) {
    const path = trimmed.slice("ipfs://".length).replace(/^ipfs\//, "");
    return `${IPFS_GATEWAY}${path}`;
  }
  if (trimmed.startsWith("ar://")) {
    return `${ARWEAVE_GATEWAY}${trimmed.slice("ar://".length)}`;
  }
  if (trimmed.startsWith("ipfs/")) {
    return `${IPFS_GATEWAY}${trimmed.slice("ipfs/".length)}`;
  }
  return trimmed;
}

/** Decode base64 to UTF-8 string (handles agent registration data URIs). */
function decodeBase64Utf8(b64: string): string {
  const cleaned = b64.replace(/\s/g, "");
  if (typeof Buffer !== "undefined") {
    try {
      return Buffer.from(cleaned, "base64").toString("utf8");
    } catch {
      // fall through
    }
  }
  if (typeof atob === "function") {
    const binary = atob(cleaned);
    // Prefer TextDecoder for proper UTF-8 from registration files
    if (typeof TextDecoder !== "undefined") {
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) {
        bytes[i] = binary.charCodeAt(i);
      }
      return new TextDecoder("utf-8").decode(bytes);
    }
    // Legacy path used by some btoa(unescape(encodeURIComponent)) payloads
    try {
      return decodeURIComponent(
        Array.from(binary, (c) => `%${c.charCodeAt(0).toString(16).padStart(2, "0")}`).join(
          ""
        )
      );
    } catch {
      return binary;
    }
  }
  return "";
}

/** Decode a registration data URI. Returns null when the URI is not JSON. */
export function parseAgentDataUri(uri: string): unknown {
  return parseDataUriJson(uri);
}

function parseDataUriJson(uri: string): AgentMetadata | null {
  try {
    const trimmed = uri.trim();
    // data:application/json;base64,...  (optional charset)
    const b64Match = trimmed.match(
      /^data:application\/json(?:;[^,]*?)?;base64,([\s\S]+)$/i
    );
    if (b64Match?.[1]) {
      const json = decodeBase64Utf8(b64Match[1]);
      return JSON.parse(json) as AgentMetadata;
    }
    if (trimmed.startsWith("data:application/json,")) {
      const raw = decodeURIComponent(
        trimmed.slice("data:application/json,".length)
      );
      return JSON.parse(raw) as AgentMetadata;
    }
    if (trimmed.startsWith("data:application/json;utf8,")) {
      const raw = decodeURIComponent(
        trimmed.slice("data:application/json;utf8,".length)
      );
      return JSON.parse(raw) as AgentMetadata;
    }
    // Generic data:application/json;charset=utf-8,...
    const plainMatch = trimmed.match(
      /^data:application\/json(?:;charset=[^,]+)?,([\s\S]+)$/i
    );
    if (plainMatch?.[1] && !trimmed.toLowerCase().includes(";base64,")) {
      try {
        return JSON.parse(decodeURIComponent(plainMatch[1])) as AgentMetadata;
      } catch {
        return JSON.parse(plainMatch[1]) as AgentMetadata;
      }
    }
  } catch {
    return null;
  }
  return null;
}

function extractCapabilities(meta: AgentMetadata): string[] {
  if (Array.isArray(meta.capabilities) && meta.capabilities.length > 0) {
    return meta.capabilities.map(stringValue).filter(Boolean);
  }
  if (!Array.isArray(meta.attributes)) return [];

  const attributes = meta.attributes.filter((attribute) => attribute && typeof attribute === "object");
  const fromAttrs = attributes
    .filter((a) => {
      const t = stringValue(a.trait_type).toLowerCase();
      return (
        t === "capability" ||
        t === "capabilities" ||
        t === "skill" ||
        t === "skills" ||
        t === "tag" ||
        t === "tags"
      );
    })
    .map((a) => traitValue(a.value))
    .filter(Boolean);

  if (fromAttrs.length > 0) return fromAttrs;

  // Fallback: collect a few non-generic trait values as soft tags
  return attributes
    .slice(0, 4)
    .map((a) => {
      const type = stringValue(a.trait_type);
      const value = traitValue(a.value);
      return type && value ? `${type}: ${value}` : value;
    })
    .filter(Boolean);
}

function normalizeStatus(value: unknown): AgentStatus | undefined {
  if (typeof value !== "string") return undefined;
  const v = value.toLowerCase();
  if (v === "online" || v === "busy" || v === "offline" || v === "unknown") {
    return v;
  }
  return undefined;
}

/**
 * Fetch + normalize agent registration / ERC-721 metadata from a tokenURI.
 * Never throws — returns empty object on failure.
 */
export async function fetchAgentMetadata(
  tokenURI: string | undefined
): Promise<AgentMetadata> {
  if (!tokenURI) return {};

  // Inline JSON data URIs
  if (tokenURI.startsWith("data:")) {
    return asMetadata(parseDataUriJson(tokenURI));
  }

  const url = resolveUri(tokenURI);
  if (!url || !/^https?:\/\//i.test(url)) {
    return {};
  }

  try {
    const res = await fetch(url, {
      signal: AbortSignal.timeout(12_000),
      credentials: "omit",
      referrerPolicy: "no-referrer",
    });
    if (!res.ok) return {};
    const contentType = res.headers.get("content-type") ?? "";
    if (
      contentType.includes("application/json") ||
      contentType.includes("text/plain") ||
      contentType.includes("text/json") ||
      url.endsWith(".json")
    ) {
      const data = (await res.json()) as AgentMetadata;
      return asMetadata(data);
    }
    // Some gateways omit content-type — try JSON parse anyway
    const text = await res.text();
    try {
      return asMetadata(JSON.parse(text));
    } catch {
      return {};
    }
  } catch {
    return {};
  }
}

/** Map raw metadata into display fields used by Agent. */
export function normalizeAgentMetadata(meta: AgentMetadata): {
  name?: string;
  description?: string;
  image?: string;
  capabilities: string[];
  categories: string[];
  reputation: number | null;
  price: string | null;
  status: AgentStatus;
} {
  const capabilities = extractCapabilities(meta);
  const categories = Array.isArray(meta.categories)
    ? meta.categories.map(stringValue).filter(Boolean)
    : [];

  let reputation: number | null =
    typeof meta.reputation === "number" && Number.isFinite(meta.reputation)
      ? meta.reputation
      : null;

  if (reputation == null && Array.isArray(meta.attributes)) {
    const repAttr = meta.attributes.find((a) =>
      stringValue(a?.trait_type).toLowerCase().includes("reputation")
    );
    if (repAttr && repAttr.value != null) {
      const n = Number(traitValue(repAttr.value));
      if (Number.isFinite(n)) reputation = n;
    }
  }

  let price: string | null = null;
  if (meta.price != null) {
    price = typeof meta.price === "number" ? `${meta.price} USDC` : stringValue(meta.price) || null;
  } else if (Array.isArray(meta.attributes)) {
    const priceAttr = meta.attributes.find((a) => {
      const t = stringValue(a?.trait_type).toLowerCase();
      return t.includes("price") || t.includes("rate") || t.includes("fee");
    });
    if (priceAttr?.value != null) price = traitValue(priceAttr.value) || null;
  }

  return {
    name: stringValue(meta.name) || undefined,
    description: stringValue(meta.description) || undefined,
    image: resolveUri(meta.image),
    capabilities,
    categories,
    reputation,
    price,
    status: normalizeStatus(meta.status) ?? "unknown",
  };
}

export type DisplayMeta = {
  name?: string;
  description?: string;
  image?: string;
  categories: string[];
  capabilities: string[];
};

/** Parse tokenURI into display fields (never throws). */
export async function loadDisplayMeta(
  tokenURI: string | undefined
): Promise<DisplayMeta> {
  const raw = await fetchAgentMetadata(tokenURI);
  const n = normalizeAgentMetadata(raw);
  return {
    name: n.name,
    description: n.description,
    image: n.image,
    categories: n.categories,
    capabilities: n.capabilities,
  };
}

