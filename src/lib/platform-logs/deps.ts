import "server-only";
import { createAdminClient } from "@/lib/supabase/admin";
import { scrubSecrets } from "../secrets.ts";
import {
  filterEvents,
  ingestionEvent,
  integrationEvent,
  liveUpdateEvent,
  mergeEvents,
  personaEvent,
  PER_SOURCE_LIMIT,
  ruleEvent,
  slackEvent,
  type EventSource,
  type PlatformEvent,
  type PlatformLogQuery,
} from "./core.ts";

/** Real wiring (service role — callers must have checked admin first). Read-only. */

export type PlatformLogResult = { events: PlatformEvent[]; unavailable: EventSource[] };

type Reader = { source: EventSource; read: () => Promise<(PlatformEvent | null)[]> };

export async function listPlatformEvents(q: PlatformLogQuery): Promise<PlatformLogResult> {
  const db = createAdminClient();
  const rows = async <T>(p: PromiseLike<{ data: T[] | null; error: { message: string } | null }>) => {
    const { data, error } = await p;
    if (error) throw new Error(error.message);
    return data ?? [];
  };

  const readers: Reader[] = [
    {
      source: "slack",
      read: async () =>
        (
          await rows(
            db
              .from("slack_logs")
              .select("id, created_at, trigger, channel_id, user_message, bot_response, status, skip_reason, error, escalated, model_used, latency_ms, metadata")
              .order("created_at", { ascending: false })
              .limit(PER_SOURCE_LIMIT),
          )
        ).map(slackEvent),
    },
    {
      source: "ingestion",
      read: async () =>
        (
          await rows(
            db
              .from("raw_inputs")
              .select("id, updated_at, source_type, source_tag, title, original_filename, status, error, chunk_count")
              .order("updated_at", { ascending: false })
              .limit(PER_SOURCE_LIMIT),
          )
        ).map(ingestionEvent),
    },
    {
      source: "llm",
      read: async () =>
        (
          await rows(
            db
              .from("external_integrations")
              .select("id, name, provider, last_test_status, last_test_message, last_tested_at")
              .not("last_tested_at", "is", null)
              .order("last_tested_at", { ascending: false })
              .limit(PER_SOURCE_LIMIT),
          )
        ).map(integrationEvent),
    },
    {
      source: "admin",
      read: async () => {
        const [rules, updates, personas] = await Promise.all([
          rows(db.from("knowledge_rules").select("id, title, status, slack_log_id, raw_input_id, reviewed_at, updated_at").order("updated_at", { ascending: false }).limit(PER_SOURCE_LIMIT)),
          rows(db.from("live_updates").select("id, title, is_active, expires_at, updated_at").order("updated_at", { ascending: false }).limit(20)),
          rows(db.from("persona_config").select("id, name, version, is_active, updated_at").order("updated_at", { ascending: false }).limit(10)),
        ]);
        return [...rules.map(ruleEvent), ...updates.map((u) => liveUpdateEvent(u)), ...personas.map(personaEvent)];
      },
    },
  ];

  const settled = await Promise.allSettled(readers.map((r) => r.read()));
  const unavailable: EventSource[] = [];
  const groups = settled.map((s, i) => {
    if (s.status === "fulfilled") return s.value;
    unavailable.push(readers[i].source);
    console.error(`[platform-logs] ${readers[i].source} read failed:`, scrubSecrets(String((s.reason as Error)?.message ?? s.reason)).slice(0, 500));
    return [];
  });
  return { events: filterEvents(mergeEvents(groups), q), unavailable };
}
