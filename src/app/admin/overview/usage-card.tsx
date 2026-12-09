import { Card, CardHeader, cn } from "@/components/ui";
import { compact } from "@/lib/overview-core";
import { formatBytes, formatFiles, type Quota, type Usage } from "@/lib/usage-core";

const BAR: Record<Quota["level"], string> = {
  ok: "bg-brand-gradient",
  warn: "bg-amber-400",
  critical: "bg-red-400",
  unknown: "bg-transparent",
};
const LABEL: Record<Quota["level"], string> = { ok: "text-muted", warn: "text-amber-300", critical: "text-red-300", unknown: "text-muted" };

function Meter({ title, value, quota, sub }: { title: string; value: string; quota: Quota; sub: string }) {
  return (
    <div className="flex flex-col gap-2 rounded-xl border border-border bg-black/20 p-4">
      <div className="flex items-baseline justify-between gap-3">
        <p className="text-xs font-medium text-muted">{title}</p>
        <p className={cn("text-xs tabular-nums", LABEL[quota.level])}>{quota.label}</p>
      </div>
      <p className="text-2xl font-semibold tracking-tight tabular-nums">{value}</p>
      <div
        className="h-1.5 overflow-hidden rounded-full bg-white/[0.06]"
        role="meter"
        aria-label={`${title}: ${quota.label} (Supabase Free plan)`}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={quota.pct === null ? undefined : Math.min(100, Math.round(quota.pct * 10) / 10)}
      >
        <div className={cn("h-full rounded-full", BAR[quota.level])} style={{ width: `${quota.bar}%` }} />
      </div>
      <p className="truncate text-xs text-muted" title={sub}>
        {sub}
      </p>
    </div>
  );
}

export function UsageCard({ usage }: { usage: Usage }) {
  const { storage, database, note } = usage;
  const storageValue = storage.state === "partial" ? `≥ ${formatBytes(storage.bytes)}` : formatBytes(storage.bytes);
  const buckets =
    storage.state === "unavailable"
      ? "Storage unavailable"
      : storage.buckets.length
        ? storage.buckets.map((b) => `${b.name} ${formatBytes(b.bytes)}`).join(" · ")
        : "No buckets yet";

  return (
    <Card className="flex h-full flex-col">
      <CardHeader title="Supabase Storage & DB" description="Usage against the Supabase Free plan (1 GB file storage · 500 MB database)." />
      <div className="grid gap-3 sm:grid-cols-2">
        <Meter title="File storage" value={storageValue} quota={storage.quota} sub={`${formatFiles(storage.objects)} · ${buckets}`} />
        <Meter title="Database" value={formatBytes(database.bytes)} quota={database.quota} sub="Postgres data + indexes" />
      </div>

      <dl className="mt-4 grid grid-cols-2 gap-x-6 gap-y-2 sm:grid-cols-4">
        {database.tables.map((t) => (
          <div key={t.key} className="min-w-0">
            <dt className="truncate text-xs text-muted" title={t.label}>
              {t.label}
            </dt>
            <dd className="flex items-baseline gap-1.5">
              <span className="text-lg font-semibold tabular-nums">{compact(t.rows)}</span>
              {t.bytes !== null && <span className="text-xs text-muted tabular-nums">{formatBytes(t.bytes)}</span>}
            </dd>
          </div>
        ))}
      </dl>

      {note && <p className="mt-auto pt-3 text-xs text-muted">{note}</p>}
    </Card>
  );
}
