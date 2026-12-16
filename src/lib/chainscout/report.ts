import { singleWalletAddress } from "../bidEligibility.ts";
import type { ScanResult } from "./types";

export const walletReportTag = "wallet report";

export function reportTarget(job: { title: string; description: string; skills: readonly string[] }): string | null {
  if (!job.skills.includes(walletReportTag)) return null;
  return singleWalletAddress(job.title, job.description);
}

export function formatReport(scan: ScanResult): string | null {
  const responsive = scan.chains.filter(c => c.transactions !== null || c.outgoing !== null || c.nativeBalance !== null || c.firstSeen !== null);
  if (!responsive.length) return null;
  const indexed = responsive.filter(c => c.transactions !== null);
  const labels = scan.flags.slice(0, 3).map(f => f.label.slice(0, 36) + " (" + f.chain.slice(0, 18) + ")");
  const checked = scan.chains.filter(c => c.securityChecked);
  const first = scan.oldest;
  const report = [
    "ChainScout wallet report • " + scan.address,
    "Scanned " + scan.scannedAt + " • Activity data from " + responsive.map(c => c.label).join(", ") + ".",
    "Indexed transactions: " + (indexed.length ? indexed.map(c => c.label + " " + c.transactions!.toLocaleString("en-US")).join(", ") : "unavailable") + ".",
    "Earliest observed activity: " + (first ? first.firstSeen + " on " + first.chain + (first.source === "outgoing" ? " (outgoing)" : "") : "unavailable") + ".",
    "Risk labels: " + (labels.length ? labels.join(", ") : checked.length ? "none returned" : "unavailable") + " (" + checked.length + "/" + scan.chains.length + " chains checked).",
    "Recent DEX volume: " + (scan.dexVolumeUsd === null ? "unavailable" : new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 2 }).format(scan.dexVolumeUsd)) + " in the supported-router sample (up to 100 recent transactions per indexed chain).",
  ].join("\n");
  return Buffer.byteLength(report, "utf8") <= 1200 ? report : null;
}
