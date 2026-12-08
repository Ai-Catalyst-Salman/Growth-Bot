import { Card, CardHeader, Chip } from "@/components/ui";
import { compact } from "@/lib/overview-core";
import { formatBytes, formatFiles, type Usage } from "@/lib/usage-core";

function Stat({ label, value, sub }: { label: string; value: string; sub: string }) {
  return (
    <div className="rounded-xl border border-border bg-black/20 p-4">
      <p className="font-mono text-[10.5px] tracking-[0.12em] text-muted uppercase">{label}</p>
      <p className="mt-1 text-2xl font-semibold tracking-tight">{value}</p>
      <p className="mt-0.5 text-xs text-muted">{sub}</p>
    </div>
  );
}

export function UsageCard({ usage }: { usage: Usage }) {
  const { storage, database, note } = usage;
  const storageValue = storage.state === "partial" ? `≥ ${formatBytes(storage.bytes)}` : formatBytes(storage.bytes);
  const bucketLine =
    storage.state === "unavailable"
      ? "Storage unavailable"
      : storage.buckets.length
        ? storage.buckets.map((b) => `${b.name} · ${formatBytes(b.bytes)}`).join("  ·  ")
        : "No buckets";

  return (
    <Card>
      <CardHeader title="Supabase Storage & DB" description="How much data the platform is holding — files, database and knowledge tables." />
      <div className="grid gap-3 sm:grid-cols-2">
        <Stat label="Storage used" value={storageValue} sub={`${formatFiles(storage.objects)} · ${bucketLine}`} />
        <Stat label="Database size" value={formatBytes(database.bytes)} sub="Postgres, incl. indexes" />
      </div>

      <table className="mt-4 w-full text-sm">
        <thead>
          <tr className="text-left font-mono text-[10.5px] tracking-[0.12em] text-muted uppercase">
            <th className="py-2 font-normal">Table</th>
            <th className="py-2 text-right font-normal">Rows</th>
            <th className="py-2 text-right font-normal">On disk</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-border">
          {database.tables.map((t) => (
            <tr key={t.key}>
              <td className="py-2">
                {t.label} <Chip>{t.key}</Chip>
              </td>
              <td className="py-2 text-right font-mono">{compact(t.rows)}</td>
              <td className="py-2 text-right font-mono text-muted">{formatBytes(t.bytes)}</td>
            </tr>
          ))}
        </tbody>
      </table>

      {note && <p className="mt-3 text-xs text-muted">{note}</p>}
    </Card>
  );
}
