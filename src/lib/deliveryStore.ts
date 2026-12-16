import { keccak256, type Address } from "viem";
import { normalizeEnvelope, receiptFor, verifiedKey, receiptPattern, deliveryScope } from "../../public/zenthra-delivery.mjs";

type Command = (args: (string | number)[]) => Promise<unknown>;
export type DeliveryJob = { escrow: Address; id: bigint; poster: Address; agent: Address; agentId: bigint };
export type Registration = { key: string; signature: string };
export const inboxKey = (wallet: string) => "zenthra:5042:inbox:1:" + wallet.toLowerCase();
const storageKey = (receipt: string) => "zenthra:5042:work:" + receipt;

export async function readInbox(command: Command, wallet: string): Promise<Registration | null> {
  const raw = await command(["GET", inboxKey(wallet)]);
  if (raw === null) return null;
  if (typeof raw !== "string") throw Error("Delivery storage unavailable.");
  const { key, signature } = JSON.parse(raw);
  await verifiedKey(wallet, { key, signature });
  return { key, signature };
}

export async function loadEnvelope(command: Command, job: DeliveryJob, receipt: string) {
  if (!receiptPattern.test(receipt)) return null;
  const raw = await command(["GET", storageKey(receipt)]);
  if (typeof raw !== "string") return null;
  const envelope = normalizeEnvelope(JSON.parse(raw));
  return receiptFor(job, envelope) === receipt ? envelope : null;
}

// Each content address is immutable. The receipt stays valid throughout review
// and settlement. Do not give confirmed ciphertext a short-lived cache TTL.
export async function storeEnvelope(command: Command, job: DeliveryJob, value: unknown) {
  const envelope = normalizeEnvelope(value);
  const receipt = receiptFor(job, envelope);
  const poster = await readInbox(command, job.poster);
  if (!poster || poster.key !== envelope.poster.key) throw Error("The poster's public key could not be verified.");
  await command(["SET", storageKey(receipt), JSON.stringify(envelope), "NX"]);
  if (!await loadEnvelope(command, job, receipt)) throw Error("Encrypted storage verification failed.");
  return receipt;
}

export function challengeKey(job: DeliveryJob, receipt: string, role: string, proof: `0x${string}`) {
  return ["zenthra:5042:delivery-access", deliveryScope(job), receipt, role, keccak256(proof)].join(":");
}
