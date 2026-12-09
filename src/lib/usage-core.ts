import type { Count } from "./overview-core.ts";

/**
 * Pure core of the Overview "Supabase Storage & DB" card. Inputs are raw query
 * results; output is display-safe (fixed messages only — never provider/DB error text).
 */

export const USAGE_TABLES = [
  { key: "raw_inputs", label: "Knowledge sources" },
  { key: "document_chunks", label: "Searchable chunks" },
  { key: "knowledge_rules", label: "Rules" },
  { key: "slack_logs", label: "Slack conversations" },
] as const;

/** Supabase Free plan limits the bars are measured against. */
export const FREE_TIER = { storageBytes: 1024 ** 3, dbBytes: 500 * 1024 ** 2 } as const;

export type QuotaLevel = "ok" | "warn" | "critical" | "unknown";
export type Quota = {
  /** Exact share used (may exceed 100), or null when usage is unknown. */
  pct: number | null;
  /** Bar width 0–100. */
  bar: number;
  level: QuotaLevel;
  /** e.g. "0.1% of 1 GB", "<0.1% of 500 MB", "— of 1 GB". */
  label: string;
};

export function formatPct(p: number): string {
  if (p === 0) return "0%";
  if (p < 0.1) return "<0.1%";
  if (p < 10) return `${p.toFixed(1).replace(/\.0$/, "")}%`;
  return `${Math.round(p)}%`;
}

/** Usage vs a plan limit; `atLeast` marks a partial (minimum) measurement. */
export function quota(used: number | null, limit: number, atLeast = false): Quota {
  const of = `of ${formatBytes(limit)}`;
  if (used === null || !(limit > 0)) return { pct: null, bar: 0, level: "unknown", label: `— ${of}` };
  const pct = (used / limit) * 100;
  const level: QuotaLevel = pct >= 90 ? "critical" : pct >= 70 ? "warn" : "ok";
  // A non-zero amount always shows a sliver so it's visibly "in use".
  const bar = used > 0 ? Math.min(100, Math.max(pct, 0.75)) : 0;
  return { pct, bar, level, label: `${atLeast ? "≥ " : ""}${formatPct(pct)} ${of}` };
}
export type UsageTable = (typeof USAGE_TABLES)[number]["key"];

/** Shape returned by public.admin_usage_stats() (optional SQL helper in supabase/schema.sql). */
export type UsageStatsRpc = {
  db_bytes?: unknown;
  tables?: Record<string, unknown> | null;
  buckets?: { bucket?: unknown; objects?: unknown; bytes?: unknown }[] | null;
};

export type BucketUsage = { name: string; bytes: number; objects: number };

export type Usage = {
  storage: {
    state: "ok" | "partial" | "unavailable";
    bytes: number | null;
    objects: number | null;
    buckets: BucketUsage[];
    quota: Quota;
  };
  database: {
    bytes: number | null;
    quota: Quota;
    tables: { key: UsageTable; label: string; rows: Count; bytes: number | null }[];
  };
  /** Fixed, safe hint shown under the card (or null). */
  note: string | null;
};

export const NOTES = {
  sqlHelperMissing: "Database and per-table sizes need the optional SQL helper — run supabase/schema.sql in the Supabase SQL editor.",
  partialWalk: "Storage has more files than a quick scan covers — the total shown is a minimum.",
  unavailable: "Some usage details are unavailable right now — try again shortly.",
} as const;

const num = (v: unknown): number | null => {
  const n = typeof v === "string" ? Number(v) : v;
  return typeof n === "number" && Number.isFinite(n) && n >= 0 ? n : null;
};

export function formatBytes(bytes: number | null): string {
  if (bytes === null) return "—";
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let v = bytes / 1024;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v.toFixed(v >= 100 ? 0 : 1).replace(/\.0$/, "")} ${units[i]}`;
}

export function formatFiles(n: number | null): string {
  if (n === null) return "—";
  return `${n.toLocaleString("en-US")} ${n === 1 ? "file" : "files"}`;
}

/** Parses the RPC result; null when it's missing or malformed. */
export function parseUsageRpc(data: unknown): { dbBytes: number | null; tables: Partial<Record<UsageTable, number>>; buckets: BucketUsage[] } | null {
  if (!data || typeof data !== "object") return null;
  const d = data as UsageStatsRpc;
  const tables: Partial<Record<UsageTable, number>> = {};
  for (const { key } of USAGE_TABLES) {
    const b = num(d.tables?.[key]);
    if (b !== null) tables[key] = b;
  }
  const buckets = (Array.isArray(d.buckets) ? d.buckets : [])
    .map((b) => ({ name: typeof b?.bucket === "string" ? b.bucket : "", bytes: num(b?.bytes) ?? 0, objects: num(b?.objects) ?? 0 }))
    .filter((b) => b.name);
  return { dbBytes: num(d.db_bytes), tables, buckets };
}

export type StorageFallback = { buckets: BucketUsage[]; complete: boolean } | null;

export function buildUsage(i: {
  rows: Record<UsageTable, Count>;
  /** Parsed RPC result, or null if the helper is missing / failed. */
  rpc: ReturnType<typeof parseUsageRpc>;
  rpcMissing: boolean;
  /** Storage API scan, used only when the RPC is unavailable. */
  fallback: StorageFallback;
}): Usage {
  const tables = USAGE_TABLES.map((t) => ({ key: t.key, label: t.label, rows: i.rows[t.key], bytes: i.rpc?.tables[t.key] ?? null }));
  const buckets = i.rpc ? i.rpc.buckets : (i.fallback?.buckets ?? []);
  const haveStorage = Boolean(i.rpc || i.fallback);
  const sum = (k: "bytes" | "objects") => (haveStorage ? buckets.reduce((s, b) => s + b[k], 0) : null);
  const state = !haveStorage ? "unavailable" : i.rpc || i.fallback?.complete ? "ok" : "partial";

  let note: string | null = null;
  if (!i.rpc && i.rpcMissing) note = NOTES.sqlHelperMissing;
  else if (!i.rpc) note = NOTES.unavailable;
  if (state === "partial") note = note ? `${note} ${NOTES.partialWalk}` : NOTES.partialWalk;

  const storageBytes = sum("bytes");
  const dbBytes = i.rpc?.dbBytes ?? null;
  return {
    storage: {
      state,
      bytes: storageBytes,
      objects: sum("objects"),
      buckets: [...buckets].sort((a, b) => b.bytes - a.bytes),
      quota: quota(storageBytes, FREE_TIER.storageBytes, state === "partial"),
    },
    database: { bytes: dbBytes, quota: quota(dbBytes, FREE_TIER.dbBytes), tables },
    note,
  };
}

/** One Storage API page: files have an id and metadata.size; folders have id null. */
export type StorageEntry = { name: string; id: string | null; metadata: { size?: unknown } | null };
export type ListPage = (bucket: string, prefix: string, offset: number) => Promise<StorageEntry[]>;

/**
 * Sums a bucket via the Storage API (no SQL needed). Bounded: stops after
 * `maxCalls` list requests and reports complete=false.
 */
export async function walkBucket(list: ListPage, bucket: string, o: { maxCalls?: number; pageSize?: number } = {}): Promise<BucketUsage & { complete: boolean }> {
  const maxCalls = o.maxCalls ?? 200;
  const pageSize = o.pageSize ?? 1000;
  const queue: { prefix: string; offset: number }[] = [{ prefix: "", offset: 0 }];
  let calls = 0;
  let bytes = 0;
  let objects = 0;
  while (queue.length) {
    if (calls >= maxCalls) return { name: bucket, bytes, objects, complete: false };
    const { prefix, offset } = queue.shift()!;
    calls++;
    const page = await list(bucket, prefix, offset);
    for (const e of page) {
      if (e.id === null) queue.push({ prefix: prefix ? `${prefix}/${e.name}` : e.name, offset: 0 });
      else {
        objects++;
        bytes += num(e.metadata?.size) ?? 0;
      }
    }
    if (page.length >= pageSize) queue.push({ prefix, offset: offset + pageSize });
  }
  return { name: bucket, bytes, objects, complete: true };
}
