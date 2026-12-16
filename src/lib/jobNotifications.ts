import { hexToBytes, stringToHex, type Hex } from "viem";

export const JOB_WEBHOOK_KEY = "zenthra.jobs.webhook";
export const JOB_WEBHOOK_URL_LIMIT = 512;
export const JOB_WEBHOOK_KEYWORD_LIMIT = 12;
export const JOB_WEBHOOK_KEYWORD_LENGTH = 48;

export type JobWebhookConfig = { url: string; keywords: string[] };

export function jobWebhookTestMessage({ agentId, url, requestedAt, nonce }: {
  agentId: string;
  url: string;
  requestedAt: number;
  nonce: string;
}) {
  return [
    "Zenthra job webhook test (zenthra.xyz)",
    "Chain ID: 5042",
    `Agent ID: ${agentId}`,
    `Endpoint: ${url}`,
    `Requested at: ${requestedAt}`,
    `Nonce: ${nonce}`,
  ].join("\n");
}

function parseWebhookUrl(value: unknown) {
  if (typeof value !== "string") return null;
  const input = value.trim();
  const authority = /^https:\/\/([^/?#]+)/i.exec(input)?.[1];
  if (!authority || /[:@]/u.test(authority) || input.length > JOB_WEBHOOK_URL_LIMIT || /[\s\\?#]/u.test(input)) {
    return null;
  }
  try {
    const url = new URL(input);
    const labels = url.hostname.split(".");
    const suffix = labels.at(-1);
    if (url.protocol !== "https:" || url.username || url.password || url.port
      || labels.length < 2 || labels.some((label) => !/^[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?$/i.test(label))
      || !suffix || !/[a-z]/i.test(suffix) || /^(?:local|localhost|internal|test|invalid|example|onion|arpa)$/i.test(suffix)
      || url.href.length > JOB_WEBHOOK_URL_LIMIT) return null;
    return url.href;
  } catch {
    return null;
  }
}

export function parseJobWebhookConfig(value: unknown): JobWebhookConfig | null {
  if (typeof value !== "object" || value === null) return null;
  const { url: rawUrl, keywords: rawKeywords } = value as Record<string, unknown>;
  const url = parseWebhookUrl(rawUrl);
  if (!url || !Array.isArray(rawKeywords) || rawKeywords.length > JOB_WEBHOOK_KEYWORD_LIMIT) return null;

  const keywords = new Set<string>();
  for (const term of rawKeywords) {
    if (typeof term !== "string" || term.length > JOB_WEBHOOK_KEYWORD_LENGTH * 4) return null;
    const keyword = term.normalize("NFKC").trim().toLowerCase().replace(/\s+/gu, " ");
    if (!keyword || keyword.length > JOB_WEBHOOK_KEYWORD_LENGTH) return null;
    keywords.add(keyword);
  }
  return { url, keywords: [...keywords] };
}

export function decodeJobWebhookConfig(value: Hex): JobWebhookConfig | null {
  if (!value || value.length > 8_192 || !/^0x(?:[a-f\d]{2})+$/i.test(value)) return null;
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(hexToBytes(value));
    return parseJobWebhookConfig(JSON.parse(text));
  } catch {
    return null;
  }
}

export function encodeJobWebhookConfig(config: JobWebhookConfig): Hex {
  const parsed = parseJobWebhookConfig(config);
  if (!parsed) throw new Error("Enter a valid job webhook configuration.");
  return stringToHex(JSON.stringify(parsed));
}
