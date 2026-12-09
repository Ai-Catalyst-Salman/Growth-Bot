import "server-only";
import { getRuntimeConfig, listIntegrationsPublic } from "@/lib/config";
import { createAdminClient } from "@/lib/supabase/admin";
import { customLlmId } from "@/lib/settings-schema";
import { assemble, type Overview, type Settled } from "./overview-core.ts";

/** Overview plus the moment it was read (used for relative times — keeps render pure). */
export type OverviewData = Overview & { asOf: number };

/**
 * Command Center data. Call ONLY after the admin check (service-role client).
 * Every query is a head count or a tiny metadata select — never content_text or secrets.
 * Queries run in parallel; any that fail become "unavailable" in the result instead of throwing.
 */
export async function getOverview(): Promise<OverviewData> {
  const db = createAdminClient();
  const asOf = Date.now();
  const now = new Date(asOf).toISOString();
  const head = (table: string) => db.from(table).select("id", { count: "exact", head: true });

  const queries = {
    kbTotal: head("raw_inputs"),
    kbIndexed: head("raw_inputs").eq("status", "indexed"),
    kbInFlight: head("raw_inputs").in("status", ["pending", "processing"]),
    kbFailed: head("raw_inputs").eq("status", "failed"),
    vecTotal: head("document_chunks"),
    vecManual: head("document_chunks").eq("metadata->>source_type", "manual"),
    vecText: head("document_chunks").eq("metadata->>source_type", "text_file"),
    vecVoice: head("document_chunks").eq("metadata->>source_type", "voice_note"),
    rulesApproved: head("knowledge_rules").eq("status", "approved"),
    rulesPending: head("knowledge_rules").eq("status", "pending"),
    live: head("live_updates").eq("is_active", true).lte("starts_at", now).or(`expires_at.is.null,expires_at.gt."${now}"`),
    slackLogs: head("slack_logs"),
    persona: db.from("persona_config").select("name, version, guardrails").eq("is_active", true).limit(1).maybeSingle(),
    recent: db
      .from("raw_inputs")
      .select("id, title, source_type, status, chunk_count, created_at")
      .order("created_at", { ascending: false })
      .limit(5),
    // Display-safe columns only: never `error`, bot_response or user ids.
    slackRecent: db
      .from("slack_logs")
      .select("id, created_at, trigger, user_message, status, escalated")
      .order("created_at", { ascending: false })
      .limit(5),
  };

  const keys = Object.keys(queries) as (keyof typeof queries)[];
  const [results, integrations, runtime] = await Promise.all([
    Promise.allSettled(keys.map((k) => queries[k])),
    listIntegrationsPublic(),
    getRuntimeConfig(),
  ]);
  const settled = Object.fromEntries(keys.map((k, i) => [k, results[i]])) as unknown as Settled;
  // Show custom LLM providers by display name instead of "custom:<uuid>".
  const label = (p: string) => {
    const id = customLlmId(p);
    return id ? (integrations.find((i) => i.id === id)?.name ?? "Deleted provider") : p;
  };
  const llm = { ...runtime.llm, provider: label(runtime.llm.provider), fallback_provider: label(runtime.llm.fallback_provider) };
  return { ...assemble(settled, { integrations, runtime: { ...runtime, llm } }), asOf };
}
