import "server-only";
import { redactSecrets } from "@/lib/api-core";
import { createAdminClient } from "@/lib/supabase/admin";
import { countOf, type Count } from "./overview-core.ts";
import { USAGE_TABLES, buildUsage, parseUsageRpc, walkBucket, type StorageFallback, type StorageEntry, type Usage, type UsageTable } from "./usage-core.ts";

/**
 * Supabase storage + database usage for the Overview. Call ONLY after the admin
 * check (service-role client). Never throws: failures become null/"unavailable"
 * with a fixed note; details go to the server log, secrets redacted.
 */

const PAGE = 1000;

function logError(what: string, err: unknown) {
  const detail = err && typeof err === "object" && "message" in err ? String((err as { message: unknown }).message) : String(err);
  console.error(`[usage] ${what}:`, redactSecrets(detail));
}

/** PostgREST "function not found" — the optional SQL helper hasn't been run. */
const isMissingFunction = (e: { code?: string } | null) => e?.code === "PGRST202" || e?.code === "42883";

export async function getUsage(): Promise<Usage> {
  try {
    const db = createAdminClient();
    const head = (t: UsageTable) => db.from(t).select("id", { count: "exact", head: true });

    const [rpcRes, ...counts] = await Promise.all([
      Promise.resolve(db.rpc("admin_usage_stats")).catch((err) => ({ data: null, error: { message: String(err), code: undefined } })),
      ...USAGE_TABLES.map((t) =>
        Promise.resolve(head(t.key))
          .then(countOf)
          .catch((): Count => null),
      ),
    ]);
    const rows = Object.fromEntries(USAGE_TABLES.map((t, i) => [t.key, counts[i]])) as Record<UsageTable, Count>;

    const rpcError = rpcRes.error as { code?: string; message?: string } | null;
    const rpcMissing = isMissingFunction(rpcError);
    if (rpcError && !rpcMissing) logError("admin_usage_stats failed", rpcError);
    const rpc = rpcError ? null : parseUsageRpc(rpcRes.data);

    let fallback: StorageFallback = null;
    if (!rpc) {
      try {
        const { data: buckets, error } = await db.storage.listBuckets();
        if (error) throw error;
        const list = async (bucket: string, prefix: string, offset: number) => {
          const { data, error: e } = await db.storage.from(bucket).list(prefix, { limit: PAGE, offset });
          if (e) throw e;
          return (data ?? []) as unknown as StorageEntry[];
        };
        const walked = await Promise.all((buckets ?? []).map((b) => walkBucket(list, b.id, { pageSize: PAGE })));
        fallback = { buckets: walked.map(({ name, bytes, objects }) => ({ name, bytes, objects })), complete: walked.every((w) => w.complete) };
      } catch (err) {
        logError("storage scan failed", err);
      }
    }

    return buildUsage({ rows, rpc, rpcMissing, fallback });
  } catch (err) {
    logError("usage failed", err);
    return buildUsage({ rows: Object.fromEntries(USAGE_TABLES.map((t) => [t.key, null])) as Record<UsageTable, Count>, rpc: null, rpcMissing: false, fallback: null });
  }
}
