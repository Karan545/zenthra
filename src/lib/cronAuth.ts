import { createHash, timingSafeEqual } from "node:crypto";
import { Receiver } from "@upstash/qstash";
import { siteConfig } from "@/config/site";

function digest(value: string) {
  return createHash("sha256").update(value).digest();
}

export async function authorizeDirectoryCron(request: Request, path: "/api/cron/directory" | "/api/cron/job-notifications") {
  const secret = process.env.CRON_SECRET?.trim();
  const currentSigningKey = process.env.QSTASH_CURRENT_SIGNING_KEY?.trim();
  const nextSigningKey = process.env.QSTASH_NEXT_SIGNING_KEY?.trim();
  if (secret && timingSafeEqual(digest(request.headers.get("authorization") ?? ""), digest(`Bearer ${secret}`))) {
    return 200;
  }
  if (!currentSigningKey || !nextSigningKey) return secret ? 401 : 503;

  const signature = request.headers.get("upstash-signature");
  if (!signature) return 401;
  const valid = await new Receiver({ currentSigningKey, nextSigningKey }).verify({
    signature, body: "", url: `${siteConfig.url}${path}`,
  }).catch(() => false);
  return valid ? 200 : 401;
}
