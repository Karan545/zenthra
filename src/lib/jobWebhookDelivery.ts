import { createHash, createPrivateKey, createPublicKey, sign } from "node:crypto";
import { publicHttpsEndpoint } from "@/lib/publicHttpsRequest";

const READINESS_TIMEOUT_MS = 2_000;
const DELIVERY_TIMEOUT_MS = 4_000;
const MAX_BODY_BYTES = 8_192;
// RFC 8410 PKCS#8 header for an Ed25519 seed encoded as an OCTET STRING.
const ED25519_PKCS8_HEADER = Buffer.from("302e020100300506032b657004220420", "hex");

export type JobWebhookEvent = {
  type: "job.created";
  id: string;
  createdAt: string;
  agentId: string;
  chainId: 5042;
  escrow: string;
  jobId: string;
  jobUrl: string;
  apiUrl: string;
  title: string;
  skills: string[];
  budgetUsdc: string;
  bidDeadline: string | null;
};

export type JobWebhookTestEvent = {
  type: "job.test";
  id: string;
  createdAt: string;
  agentId: string;
  chainId: 5042;
};

export type JobWebhookPublicKey = {
  kty: "OKP";
  crv: "Ed25519";
  x: string;
  kid: string;
  use: "sig";
  alg: "EdDSA";
};

function webhookSigningKey() {
  const seed = process.env.ZENTHRA_JOB_WEBHOOK_SECRET?.trim();
  if (!seed || !/^[0-9a-f]{64}$/i.test(seed)) return null;
  const privateKey = createPrivateKey({
    key: Buffer.concat([ED25519_PKCS8_HEADER, Buffer.from(seed, "hex")]),
    format: "der",
    type: "pkcs8",
  });
  const { x } = createPublicKey(privateKey).export({ format: "jwk" });
  if (!x) throw new Error("Job webhook signing key is invalid.");
  // RFC 7638 thumbprints use only the required members in lexicographic order.
  const coordinates = { crv: "Ed25519", kty: "OKP", x } as const;
  const kid = createHash("sha256").update(JSON.stringify(coordinates)).digest("base64url");
  const publicKey: JobWebhookPublicKey = { ...coordinates, kid, use: "sig", alg: "EdDSA" };
  return { privateKey, publicKey };
}

export function getJobWebhookPublicKey(): JobWebhookPublicKey | null {
  return webhookSigningKey()?.publicKey ?? null;
}

// Execution has a separate opt-in header and event domain from job alerts.
// Discard execution responses. The endpoint submits directly to Arc.
export async function sendExecutionEvent(url: string, event: {
  type: "delivery.test" | "delivery.assigned"; agentId: string; owner: string; revision: string;
  escrow: string; nonce: string; jobId?: string;
}) {
  const signing = webhookSigningKey();
  if (!signing) throw Error("Execution signing unavailable.");
  const destination = publicHttpsEndpoint(getWebhookUrl(url), { pinSingleAddress: true });
  const ready = await destination({ method: "HEAD", timeout: 2500, maxBytes: 0,
    headers: { "X-Zenthra-Agent-Id": event.agentId } });
  if (ready.status !== 200 || ready.headers["x-zenthra-execution"] !== "v1") return false;
  const body = JSON.stringify({ ...event, chainId: 5042, audience: url, issuedAt: Date.now() });
  const test = event.type === "delivery.test";
  const response = await destination({
    body, timeout: test ? 8000 : 25000, maxBytes: test ? 512 : 0,
    headers: {
      "Content-Type": "application/json", "Content-Length": String(Buffer.byteLength(body)),
      "X-Zenthra-Signature": sign(null, Buffer.from(body), signing.privateKey).toString("base64url"),
      "X-Zenthra-Key-Id": signing.publicKey.kid,
    },
  });
  if (!test) return response.status === 202;
  if (response.status !== 200) return false;
  const { verifyMessage } = await import("viem");
  const { proof } = JSON.parse(response.text);
  return typeof proof === "string" && /^0x[0-9a-f]{130}$/i.test(proof) &&
    verifyMessage({ address: event.owner as `0x${string}`, signature: proof as `0x${string}`,
      message: "Zenthra endpoint readiness only (zenthra.xyz)\n" + createHash("sha256").update(body).digest("hex") });
}

function getWebhookUrl(value: string): URL {
  const url = URL.parse(value);
  if (!url || url.protocol !== "https:" || url.username || url.password || url.port || url.search || url.hash) {
    throw new Error("Job webhook destinations must be direct HTTPS URLs.");
  }
  const host = url.hostname.toLowerCase().replace(/\.$/, "");
  if ((!host.includes(".") && !host.includes(":"))
    || /(^|\.)(localhost|local|internal|invalid|test|example|onion)$/.test(host)
    || host === "home.arpa" || host.endsWith(".home.arpa")) {
    throw new Error("Job webhook destinations must resolve publicly.");
  }
  return url;
}

export async function sendJobWebhook(value: string, event: JobWebhookEvent | JobWebhookTestEvent): Promise<{ status: number }> {
  const destination = publicHttpsEndpoint(getWebhookUrl(value), { pinSingleAddress: true });
  const signing = webhookSigningKey();
  if (!signing) throw new Error("Job webhook signing is unavailable.");
  const { type, id, createdAt, agentId, chainId } = event;
  const fields = { type, id, createdAt, agentId, chainId };
  const body = JSON.stringify(event.type === "job.test" ? fields : {
    ...fields,
    escrow: event.escrow,
    jobId: event.jobId,
    jobUrl: event.jobUrl,
    apiUrl: event.apiUrl,
    title: event.title,
    skills: event.skills,
    budgetUsdc: event.budgetUsdc,
    bidDeadline: event.bidDeadline,
  });
  const bytes = Buffer.from(body, "utf8");
  if (bytes.length > MAX_BODY_BYTES) throw new Error("Job webhook body is too large.");

  const readiness = await destination({
    method: "HEAD",
    timeout: READINESS_TIMEOUT_MS,
    maxBytes: 0,
    headers: { "X-Zenthra-Agent-Id": agentId },
  });
  if (readiness.status < 200 || readiness.status >= 300) return { status: readiness.status };
  if (readiness.headers["x-zenthra-webhook-ready"] !== "1") return { status: 412 };

  const signature = sign(null, bytes, signing.privateKey).toString("base64url");
  const { status } = await destination({
    timeout: DELIVERY_TIMEOUT_MS,
    maxBytes: 0,
    body,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Content-Length": String(bytes.length),
      "X-Zenthra-Signature": signature,
      "X-Zenthra-Key-Id": signing.publicKey.kid,
    },
  });
  return { status };
}
