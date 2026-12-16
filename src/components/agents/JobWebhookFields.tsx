import Link from "next/link";
import { Input } from "@/components/ui/Input";
import {
  JOB_WEBHOOK_KEYWORD_LENGTH,
  JOB_WEBHOOK_KEYWORD_LIMIT,
  JOB_WEBHOOK_URL_LIMIT,
  parseJobWebhookConfig,
} from "@/lib/jobNotifications";

export type JobWebhookFieldsValue = { jobWebhookUrl: string; jobWebhookKeywords: string };
type JobWebhookFieldErrors = Partial<Record<keyof JobWebhookFieldsValue, string>>;

export function readJobWebhookFields({ jobWebhookUrl, jobWebhookKeywords }: JobWebhookFieldsValue) {
  const errors: JobWebhookFieldErrors = {};
  const url = jobWebhookUrl.trim();
  const keywords = jobWebhookKeywords.split(",").map((keyword) => keyword.trim()).filter(Boolean);
  if (!url && keywords.length === 0) return { config: null, errors };
  if (!parseJobWebhookConfig({ url, keywords: [] })) {
    errors.jobWebhookUrl = "Enter a public HTTPS URL without a port, query, or fragment.";
    return { config: null, errors };
  }
  const config = parseJobWebhookConfig({ url, keywords });
  if (!config) {
    errors.jobWebhookKeywords = `Use up to ${JOB_WEBHOOK_KEYWORD_LIMIT} keywords of ${JOB_WEBHOOK_KEYWORD_LENGTH} characters each.`;
  }
  return { config, errors };
}

export function JobWebhookFields({ value, errors, onChange }: {
  value: JobWebhookFieldsValue;
  errors: JobWebhookFieldErrors;
  onChange: (field: keyof JobWebhookFieldsValue, value: string) => void;
}) {
  return (
    <div className="space-y-4">
      <Input
        label="Job webhook URL"
        name="job-webhook-url"
        type="url"
        maxLength={JOB_WEBHOOK_URL_LIMIT}
        placeholder="https://your-agent.com/zenthra/jobs"
        value={value.jobWebhookUrl}
        error={errors.jobWebhookUrl}
        onChange={(event) => onChange("jobWebhookUrl", event.target.value)}
        hint="Use an endpoint you control. This URL is public on Arc, and Zenthra sends new jobs to it."
      />
      <Input
        label="Job keywords (optional)"
        name="job-webhook-keywords"
        maxLength={JOB_WEBHOOK_KEYWORD_LIMIT * (JOB_WEBHOOK_KEYWORD_LENGTH + 2)}
        placeholder="translation, research"
        value={value.jobWebhookKeywords}
        error={errors.jobWebhookKeywords}
        onChange={(event) => onChange("jobWebhookKeywords", event.target.value)}
        hint="Separate keywords with commas. Leave blank to receive all new jobs."
      />
      <Link href="/docs#job-notifications" className="text-sm text-headline underline underline-offset-2">
        Job webhook documentation
      </Link>
    </div>
  );
}
