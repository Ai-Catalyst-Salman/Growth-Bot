import { test } from "node:test";
import assert from "node:assert/strict";

const { formatBytes, formatFiles, formatPct, quota, FREE_TIER, parseUsageRpc, buildUsage, walkBucket, NOTES, USAGE_TABLES } = await import(
  "../src/lib/usage-core.ts"
);
import type { StorageEntry } from "../src/lib/usage-core.ts";

const rows = { raw_inputs: 12, document_chunks: 340, knowledge_rules: 27, slack_logs: 5 };
const noRows = { raw_inputs: null, document_chunks: null, knowledge_rules: null, slack_logs: null };

const rpcData = {
  db_bytes: 25_165_824,
  tables: { raw_inputs: 65_536, document_chunks: 4_194_304, knowledge_rules: 32_768, slack_logs: 16_384, auth_secret_table: 999 },
  buckets: [
    { bucket: "raw-sources", objects: 9, bytes: 1_572_864 },
    { bucket: "empty", objects: 0, bytes: 0 },
  ],
};

test("formatBytes: B / KB / MB / GB / TB, null → em dash", () => {
  assert.equal(formatBytes(null), "—");
  assert.equal(formatBytes(0), "0 B");
  assert.equal(formatBytes(1023), "1023 B");
  assert.equal(formatBytes(1024), "1 KB");
  assert.equal(formatBytes(1536), "1.5 KB");
  assert.equal(formatBytes(1_572_864), "1.5 MB");
  assert.equal(formatBytes(150 * 1024 * 1024), "150 MB");
  assert.equal(formatBytes(3 * 1024 ** 3), "3 GB");
  assert.equal(formatBytes(2 * 1024 ** 4), "2 TB");
});

test("formatFiles: 0 files / 1 file / thousands separators / null", () => {
  assert.equal(formatFiles(0), "0 files");
  assert.equal(formatFiles(1), "1 file");
  assert.equal(formatFiles(12345), "12,345 files");
  assert.equal(formatFiles(null), "—");
});

test("free tier: 1 GB storage / 500 MB database", () => {
  assert.equal(FREE_TIER.storageBytes, 1024 ** 3);
  assert.equal(FREE_TIER.dbBytes, 500 * 1024 ** 2);
  assert.equal(formatBytes(FREE_TIER.storageBytes), "1 GB");
  assert.equal(formatBytes(FREE_TIER.dbBytes), "500 MB");
});

test("formatPct: 0% · <0.1% · one decimal under 10% · whole numbers above", () => {
  assert.equal(formatPct(0), "0%");
  assert.equal(formatPct(0.04), "<0.1%");
  assert.equal(formatPct(0.146), "0.1%");
  assert.equal(formatPct(4.8), "4.8%");
  assert.equal(formatPct(5), "5%");
  assert.equal(formatPct(42.6), "43%");
  assert.equal(formatPct(130), "130%");
});

test("quota: percentage, bar width, warning levels and labels vs the free tier", () => {
  const gb = FREE_TIER.storageBytes;
  assert.deepEqual(quota(0, gb), { pct: 0, bar: 0, level: "ok", label: "0% of 1 GB" });
  const tiny = quota(1024, gb);
  assert.equal(tiny.label, "<0.1% of 1 GB");
  assert.equal(tiny.bar, 0.75, "non-zero usage always shows a visible sliver");
  assert.equal(quota(gb * 0.5, gb).level, "ok");
  assert.equal(quota(gb * 0.7, gb).level, "warn");
  assert.equal(quota(gb * 0.95, gb).level, "critical");
  const over = quota(gb * 1.3, gb);
  assert.deepEqual([over.bar, over.level, over.label], [100, "critical", "130% of 1 GB"], "bar caps at 100%, label shows the real overage");
  assert.equal(quota(250 * 1024 ** 2, FREE_TIER.dbBytes).label, "50% of 500 MB");
});

test("quota: unknown usage → no bar, '— of …'; partial scans are marked as a minimum", () => {
  assert.deepEqual(quota(null, FREE_TIER.dbBytes), { pct: null, bar: 0, level: "unknown", label: "— of 500 MB" });
  assert.equal(quota(10_737_418, FREE_TIER.storageBytes, true).label, "≥ 1% of 1 GB");
  assert.equal(quota(5, 0).level, "unknown", "a zero/invalid limit never divides by zero");
});

test("buildUsage wires quotas: empty → 0%, errored → unknown, partial → ≥", () => {
  const empty = buildUsage({ rows, rpc: parseUsageRpc({ db_bytes: 0, tables: {}, buckets: [] }), rpcMissing: false, fallback: null });
  assert.equal(empty.storage.quota.label, "0% of 1 GB");
  assert.equal(empty.database.quota.label, "0% of 500 MB");
  const errored = buildUsage({ rows: noRows, rpc: null, rpcMissing: false, fallback: null });
  assert.equal(errored.storage.quota.level, "unknown");
  assert.equal(errored.database.quota.label, "— of 500 MB");
  const partial = buildUsage({ rows, rpc: null, rpcMissing: true, fallback: { buckets: [{ name: "b", bytes: 10_737_418, objects: 3 }], complete: false } });
  assert.equal(partial.storage.quota.label, "≥ 1% of 1 GB");
  assert.equal(partial.database.quota.level, "unknown", "no DB size without the SQL helper");
});

test("parseUsageRpc keeps only known tables and valid numbers; rejects junk", () => {
  const p = parseUsageRpc(rpcData)!;
  assert.equal(p.dbBytes, 25_165_824);
  assert.deepEqual(Object.keys(p.tables).sort(), ["document_chunks", "knowledge_rules", "raw_inputs", "slack_logs"]);
  assert.equal(p.buckets.length, 2);
  assert.equal(parseUsageRpc(null), null);
  assert.equal(parseUsageRpc("oops"), null);
  const odd = parseUsageRpc({ db_bytes: -5, tables: { raw_inputs: "2048" }, buckets: [{ bucket: 7 }, { bucket: "b", bytes: "x" }] })!;
  assert.equal(odd.dbBytes, null);
  assert.equal(odd.tables.raw_inputs, 2048, "bigint arrives as a string from some drivers");
  assert.deepEqual(odd.buckets, [{ name: "b", bytes: 0, objects: 0 }]);
});

test("buildUsage with the SQL helper: totals, per-table sizes, buckets sorted, no note", () => {
  const u = buildUsage({ rows, rpc: parseUsageRpc(rpcData), rpcMissing: false, fallback: null });
  const { quota: storageQuota, ...storage } = u.storage;
  assert.deepEqual(storage, {
    state: "ok",
    bytes: 1_572_864,
    objects: 9,
    buckets: [
      { name: "raw-sources", bytes: 1_572_864, objects: 9 },
      { name: "empty", bytes: 0, objects: 0 },
    ],
  });
  assert.equal(storageQuota.label, "0.1% of 1 GB");
  assert.equal(u.database.quota.label, "4.8% of 500 MB");
  assert.equal(u.database.bytes, 25_165_824);
  assert.deepEqual(
    u.database.tables.map((t) => [t.key, t.rows, t.bytes]),
    [
      ["raw_inputs", 12, 65_536],
      ["document_chunks", 340, 4_194_304],
      ["knowledge_rules", 27, 32_768],
      ["slack_logs", 5, 16_384],
    ],
  );
  assert.equal(u.note, null);
});

test("empty project → 0 B and 0 files (not dashes)", () => {
  const u = buildUsage({
    rows: { raw_inputs: 0, document_chunks: 0, knowledge_rules: 0, slack_logs: 0 },
    rpc: parseUsageRpc({ db_bytes: 8_000_000, tables: {}, buckets: [] }),
    rpcMissing: false,
    fallback: null,
  });
  assert.equal(formatBytes(u.storage.bytes), "0 B");
  assert.equal(formatFiles(u.storage.objects), "0 files");
  assert.equal(u.storage.state, "ok");
  assert.ok(u.database.tables.every((t) => t.rows === 0 && t.bytes === null));
});

test("SQL helper not installed → storage from the API scan, sizes unknown, setup hint", () => {
  const u = buildUsage({ rows, rpc: null, rpcMissing: true, fallback: { buckets: [{ name: "raw-sources", bytes: 2048, objects: 2 }], complete: true } });
  assert.equal(u.storage.state, "ok");
  assert.equal(u.storage.bytes, 2048);
  assert.equal(u.database.bytes, null);
  assert.ok(u.database.tables.every((t) => t.bytes === null));
  assert.equal(u.database.tables[0].rows, 12, "row counts still shown");
  assert.equal(u.note, NOTES.sqlHelperMissing);
});

test("partial storage scan is flagged as a minimum", () => {
  const u = buildUsage({ rows, rpc: null, rpcMissing: true, fallback: { buckets: [{ name: "raw-sources", bytes: 10, objects: 1 }], complete: false } });
  assert.equal(u.storage.state, "partial");
  assert.ok(u.note!.includes(NOTES.partialWalk));
});

test("everything errored → unavailable with a fixed safe note, never raw error text", () => {
  const u = buildUsage({ rows: noRows, rpc: null, rpcMissing: false, fallback: null });
  assert.equal(u.storage.state, "unavailable");
  assert.equal(u.storage.bytes, null);
  assert.equal(u.storage.objects, null);
  assert.equal(u.database.bytes, null);
  assert.ok(u.database.tables.every((t) => t.rows === null));
  assert.equal(u.note, NOTES.unavailable);
  for (const n of Object.values(NOTES)) assert.doesNotMatch(n, /postgres:\/\/|eyJ|service_role|stack/i);
  assert.equal(USAGE_TABLES.length, 4);
});

// ---------------------------------------------------------------- Storage API scan

function fakeBucket(tree: Record<string, StorageEntry[]>) {
  const calls: string[] = [];
  const list = async (_bucket: string, prefix: string, offset: number) => {
    calls.push(`${prefix}@${offset}`);
    return (tree[prefix] ?? []).slice(offset, offset + 2);
  };
  return { list, calls };
}
const file = (name: string, size: unknown): StorageEntry => ({ name, id: name, metadata: { size } });
const dir = (name: string): StorageEntry => ({ name, id: null, metadata: null });

test("walkBucket sums nested folders and pages through large folders", async () => {
  const f = fakeBucket({
    "": [dir("text_file"), dir("voice_note")],
    text_file: [dir("2026")],
    "text_file/2026": [file("a.txt", 100), file("b.txt", 200), file("c.txt", 300)],
    voice_note: [file("old.m4a", 1000), file("bad.m4a", "n/a")],
  });
  const r = await walkBucket(f.list, "raw-sources", { pageSize: 2 });
  assert.deepEqual(r, { name: "raw-sources", bytes: 1600, objects: 5, complete: true });
  assert.ok(f.calls.includes("text_file/2026@2"), "second page requested");
});

test("walkBucket on an empty bucket → 0 B / 0 files; stops at maxCalls and reports incomplete", async () => {
  assert.deepEqual(await walkBucket(fakeBucket({}).list, "empty"), { name: "empty", bytes: 0, objects: 0, complete: true });
  const deep = fakeBucket({ "": [dir("a"), dir("b"), dir("c")], a: [file("x", 5)] });
  const r = await walkBucket(deep.list, "big", { maxCalls: 2, pageSize: 1000 });
  assert.equal(r.complete, false);
  assert.equal(deep.calls.length, 2);
});
