import { Button } from "@/components/ui/Button";
import type { JobAlertStatus } from "@/lib/jobNotificationStatus";

const labels = { delivered: "Delivered", failed: "Failed", retrying: "Retry pending" } as const;
const formatter = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });

function Time({ at }: { at: number }) {
  return <time dateTime={new Date(at).toISOString()}>{formatter.format(at)}</time>;
}

export function JobAlertActivity({ data, loading, fetching, failed, onRefresh }: {
  data: JobAlertStatus | undefined;
  loading: boolean;
  fetching: boolean;
  failed: boolean;
  onRefresh: () => void;
}) {
  return (
    <div className="space-y-3">
      <div className="flex items-start justify-between gap-2">
        <div>
          <h3 className="text-sm font-semibold text-headline">Delivery status</h3>
          {data?.enabled ? (
            <p className="mt-1 text-sm text-muted">
              {data.lastDeliveredAt === null ? "No job alerts delivered yet." : <>Last job alert delivered <Time at={data.lastDeliveredAt} />.</>}
              {data.pendingRetries > 0 ? ` ${data.pendingRetries} ${data.pendingRetries === 1 ? "retry pending" : "retries pending"}.` : " No pending retries."}
            </p>
          ) : data ? <p className="mt-1 text-sm text-muted">No webhook is currently saved on Arc.</p> : null}
        </div>
        <Button type="button" size="sm" variant="ghost" onClick={onRefresh} disabled={fetching}>Refresh</Button>
      </div>
      {failed ? <p className="text-sm text-muted" role="status">Could not refresh delivery status. Try again shortly.</p> : null}
      {loading ? <p className="text-sm text-muted" role="status">Loading delivery status…</p> : null}
      {data?.attempts.length ? (
        <ul className="divide-y divide-border border-y border-border" aria-label="Recent alert deliveries">
          {data.attempts.slice(0, 6).map((row) => (
            <li key={`${row.id}:${row.at}:${row.attempt}:${row.state}`} className="space-y-1 py-2.5">
              <div className="flex items-center justify-between gap-2 text-sm">
                <span className="font-medium text-headline">{row.type === "job.test" ? "Test alert" : "Job alert"}</span>
                <span className="text-muted">{labels[row.state]}</span>
              </div>
              <p className="text-xs text-muted">
                <Time at={row.at} /> · Attempt {row.attempt}
                {row.status !== null ? ` · HTTP ${row.status}` : ""}
              </p>
              {row.nextRetryAt !== null ? <p className="text-xs text-muted">Eligible to retry after <Time at={row.nextRetryAt} />.</p> : null}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
