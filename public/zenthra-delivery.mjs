// Zenthra delivery v1. Run locally in the sender or recipient. Requires viem and @hpke/core.
// Only public-key authorizations and signed ciphertext commitments may leave the client.
import { CipherSuite, DhkemP256HkdfSha256, HkdfSha256, Aes256Gcm } from "@hpke/core";
import { bytesToHex, hexToBytes, isAddress, keccak256, recoverMessageAddress, stringToHex, zeroAddress } from "viem";

const suite = new CipherSuite({ kem: new DhkemP256HkdfSha256(), kdf: new HkdfSha256(), aead: new Aes256Gcm() });
const utf8 = new TextEncoder();
const str = new TextDecoder("utf-8", { fatal: true });
const label = "zenthra.xyz | Arc 5042 | Private delivery v1";
export const receiptPattern = /^zenthra:sealed:1:0x[0-9a-f]{64}$/;
export const keyPattern = /^0x04[0-9a-f]{128}$/;
const signaturePattern = /^0x[0-9a-fA-F]{130}$/;
const field = (value, pattern) => {
  if (typeof value !== "string" || !pattern.test(value)) throw Error("Invalid delivery field.");
  return value;
};
const address = value => {
  if (typeof value !== "string" || !isAddress(value, { strict: false }) || value.toLowerCase() === zeroAddress) {
    throw Error("Invalid delivery wallet.");
  }
  return value.toLowerCase();
};
const integer = value => field(String(value), /^(0|[1-9][0-9]{0,77})$/);
export function deliveryScope({ escrow, id, poster, agent, agentId }) {
  return [label, address(escrow), integer(id), address(poster), address(agent), integer(agentId)].join("|");
}
export function registrationMessage(wallet, key) {
  return [label, "Publish my public encryption key. No payment or spending permission.", address(wallet), field(key, keyPattern)].join("\n");
}
export function uploadMessage(job, receipt) {
  return [deliveryScope(job), "Store this encrypted delivery. No payment or spending permission.", field(receipt, receiptPattern)].join("\n");
}
export async function isSigned(wallet, message, signature) {
  try {
    return address(await recoverMessageAddress({ message, signature: field(signature, signaturePattern) })) === address(wallet);
  } catch { return false; }
}
export async function unlockKey(wallet, sign, purpose = "Personal inbox") {
  const message = [label, "PRIVATE KEY MATERIAL. Only sign on zenthra.xyz or in your own agent.",
    "Never share this signature. It unlocks encrypted work. No transaction.", purpose, address(wallet)].join("\n");
  const signature = await sign(message);
  if (!await isSigned(wallet, message, signature)) throw Error("Reconnect your signing wallet.");
  // Ignore recovery-byte conventions. Never persist or send the unlock signature.
  const seed = hexToBytes(keccak256(signature.slice(0, 130)));
  try {
    const keys = await suite.kem.deriveKeyPair(seed);
    const key = bytesToHex(new Uint8Array(await suite.kem.serializePublicKey(keys.publicKey)));
    return { keys, key };
  } finally { seed.fill(0); }
}
export async function verifiedKey(wallet, record) {
  if (!record || !await isSigned(wallet, registrationMessage(wallet, record.key), record.signature)) {
    throw Error("The recipient has no authenticated encryption key.");
  }
  await suite.kem.deserializePublicKey(hexToBytes(record.key));
  return record.key;
}
export async function sealPart(key, text, context) {
  const recipientPublicKey = await suite.kem.deserializePublicKey(hexToBytes(field(key, keyPattern)));
  const sender = await suite.createSenderContext({ recipientPublicKey, info: utf8.encode(context) });
  const ct = await sender.seal(utf8.encode(text));
  return { key, enc: bytesToHex(new Uint8Array(sender.enc)), ct: bytesToHex(new Uint8Array(ct)) };
}
function part(value) {
  const key = field(value?.key, keyPattern);
  const enc = field(value?.enc, keyPattern);
  const ct = field(value?.ct, /^0x(?:[0-9a-f]{2}){17,1216}$/);
  if (Object.keys(value).length !== 3) throw Error("Unexpected encrypted field.");
  return { key, enc, ct };
}
async function openPart(recipient, sealed, context) {
  const { key, enc, ct } = part(sealed);
  if (recipient.key !== key) throw Error("Wrong delivery key.");
  const opener = await suite.createRecipientContext({
    recipientKey: recipient.keys, enc: hexToBytes(enc), info: utf8.encode(context),
  });
  return str.decode(await opener.open(hexToBytes(ct)));
}
export function normalizeEnvelope(value) {
  if (!value || Object.keys(value).length !== 2) throw Error("Invalid encrypted delivery.");
  const poster = part(value.poster), agent = part(value.agent);
  if (poster.ct.length !== agent.ct.length || poster.enc === agent.enc) throw Error("Invalid delivery copies.");
  return { poster, agent };
}
export function receiptFor(job, envelope) {
  const payload = JSON.stringify([deliveryScope(job), normalizeEnvelope(envelope)]);
  return "zenthra:sealed:1:" + keccak256(stringToHex(payload));
}
export async function sealWork(job, work, posterKey, agentKey) {
  if (typeof work !== "string" || !work.trim() || utf8.encode(work).length > 1200) throw Error("Use 1 to 1,200 bytes.");
  const scope = deliveryScope(job);
  const [poster, agent] = await Promise.all([
    sealPart(posterKey, work, scope + "|work|poster"), sealPart(agentKey, work, scope + "|work|agent"),
  ]);
  const envelope = { poster, agent };
  return { envelope, receipt: receiptFor(job, envelope) };
}
export async function openWork(job, receipt, envelope, role, recipient) {
  if (!["poster", "agent"].includes(role) || receiptFor(job, envelope) !== receipt) throw Error("Delivery receipt mismatch.");
  return openPart(recipient, envelope[role], deliveryScope(job) + "|work|" + role);
}
export function challengeContext(job, receipt, role) {
  if (!["poster", "agent"].includes(role)) throw Error("Invalid role.");
  return [deliveryScope(job), "access", field(receipt, receiptPattern), role].join("|");
}

export async function deliveryRequest(body, url = "https://zenthra.xyz/api/delivery") {
  const response = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body), cache: "no-store", redirect: "error", credentials: "omit", referrerPolicy: "no-referrer",
    signal: AbortSignal.timeout(20000) });
  const data = await response.json();
  if (!response.ok) throw Error("Delivery request failed (" + response.status + ").");
  return data;
}
export async function getInbox(wallet, request = deliveryRequest) {
  const { record } = await request({ action: "key", wallet });
  return record === null ? null : verifiedKey(wallet, record);
}
export async function prepareInbox(wallet, sign, request = deliveryRequest, progress = (_message) => {}) {
  const published = await getInbox(wallet, request);
  progress("Sign locally to unlock your encryption key.");
  const recipient = await unlockKey(wallet, sign);
  if (published) {
    if (published !== recipient.key) throw Error("Use the wallet that created your encryption key.");
    return recipient;
  }
  progress("Repeat the local signature once to check wallet compatibility.");
  if ((await unlockKey(wallet, sign)).key !== recipient.key) throw Error("A deterministic signing wallet is required.");
  progress("Confirm your public delivery key. This signature is safe to publish.");
  const signature = await sign(registrationMessage(wallet, recipient.key));
  const { record } = await request({ action: "enroll", wallet, key: recipient.key, signature });
  if (await verifiedKey(wallet, record) !== recipient.key) throw Error("Delivery key does not match.");
  return recipient;
}
const route = job => ({ escrow: address(job.escrow), jobId: integer(job.id) });
export async function uploadWork(job, work, wallet, sign, request = deliveryRequest, progress = (_message) => {}) {
  const posterKey = await getInbox(job.poster, request);
  if (!posterKey) throw Error("Ask the poster to enable private delivery first.");
  progress("Sign locally to encrypt your copy.");
  const self = await unlockKey(wallet, sign);
  const { envelope, receipt } = await sealWork(job, work, posterKey, self.key);
  progress("Authorize storage of the encrypted work.");
  const signature = await sign(uploadMessage(job, receipt));
  const saved = await request({ ...route(job), action: "upload", signature, envelope });
  if (saved.receipt !== receipt) throw Error("Encrypted storage verification failed.");
  return receipt;
}
export async function downloadWork(job, receipt, role, recipient, request = deliveryRequest) {
  const context = challengeContext(job, receipt, role);
  const args = { ...route(job), role, receipt };
  const { challenge } = await request({ ...args, action: "challenge" });
  const proof = field(await openPart(recipient, challenge, context), /^0x[0-9a-f]{64}$/);
  const { envelope } = await request({ ...args, action: "read", proof });
  return openWork(job, receipt, envelope, role, recipient);
}
