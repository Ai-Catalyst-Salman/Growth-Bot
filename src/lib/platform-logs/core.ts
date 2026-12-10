import { z } from "zod";
import { redactPii } from "../guardrails.ts";
import { safeStoredError } from "../safe-error.ts";

/**
 * Platform logs: one timeline built from rows the app already stores (no extra table).
 * Pure — safe on server and client. Every string that reaches the UI goes through clean().
 */

export const EVENT_SOURCES = ["slack", "llm", "ingestion", "admin"] as const;
export type EventSource = (typeof EVENT_SOURCES)[number];
export const EVENT_STATUSES = ["ok", "error", "pending", "skipped"] as const;
export type EventStatus = (typeof EVENT_STATUSES)[number];

export const SOURCE_LABEL: Record<EventSource, string> = {
  slack: "Slack",
  llm: "LLM / provider",
  ingestion: "Ingestion",
  admin: "Admin",
};
export const STATUS_LABEL: Record<EventStatus, string> = { ok: "OK", error: "Error", pending: "In progress", skipped: "Skipped" };

export const PER_SOURCE_LIMIT = 50;
export const MAX_EVENTS = 150;

export type PlatformEvent = {
  id: string; // "<table>:<row id>"
  at: string; // ISO timestamp
  source: EventSource;
  where: string; // component / flow that ran it
  action: string;
  status: EventStatus;
  summary: string;
  detail: string | null;
  meta: [label: string, value: string][];
};

export const platformLogQuerySchema = z
  .object({
    source: z.enum(EVENT_SOURCES).optional(),
    status: z.enum(EVENT_STATUSES).optional(),
    q: z.string().trim().max(100).optional(),
  })
  .strict();
export type PlatformLogQuery = z.infer<typeof platformLogQuerySchema>;

/** PII/secret redaction + collapse whitespace + cap. */
export function clean(s: string | null | undefined, max = 200): string {
  const t = redactPii(String(s ?? "")).replace(/\s+/g, " ").trim();
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
}

const meta = (pairs: [string, unknown][]): [string, string][] =>
  pairs.filter(([, v]) => v !== null && v !== undefined && v !== "").map(([k, v]) => [k, clean(String(v), 80)]);

// ------------------------------------------------------------------ row → event

export type SlackLogRow = {
  id: string;
  created_at: string;
  trigger: string | null;
  channel_id: string | null;
  user_message: string | null;
  bot_response: string | null;
  status: string;
  skip_reason: string | null;
  error: string | null;
  escalated: boolean | null;
  model_used: string | null;
  latency_ms: number | null;
  metadata?: { guard?: { injection?: string | null; ungrounded?: boolean } } | null;
};

/** Guardrail trace stored by the Slack bot → short label (null = guardrails didn't step in). */
export function guardLabel(m: SlackLogRow["metadata"]): string | null {
  const g = m?.guard;
  if (g?.injection === "question") return "Injection in question — blocked";
  if (g?.injection === "retrieved") return "Injection in retrieved text — blocked";
  if (g?.ungrounded) return "Ungrounded answer — replaced by fallback";
  return null;
}

const SLACK_STATUS: Record<string, EventStatus> = { responded: "ok", human_handled: "ok", queued: "pending", skipped: "skipped", error: "error" };
const SLACK_ACTION: Record<string, string> = {
  responded: "Bot answered",
  human_handled: "Growth Head answered",
  queued: "Waiting in grace window",
  skipped: "Message skipped",
  error: "Answer failed",
};

export function slackEvent(r: SlackLogRow): PlatformEvent {
  const status = SLACK_STATUS[r.status] ?? "pending";
  return {
    id: `slack_logs:${r.id}`,
    at: r.created_at,
    source: "slack",
    where: `Slack bot · ${r.trigger === "dm" ? "DM" : r.trigger ?? "message"}`,
    action: SLACK_ACTION[r.status] ?? clean(r.status, 40),
    status,
    summary: clean(r.user_message) || "(no text)",
    detail: status === "error" ? safeStoredError(r.error) : r.skip_reason ? `Skipped: ${clean(r.skip_reason, 200)}` : clean(r.bot_response, 400) || null,
    meta: meta([
      ["Channel", r.trigger === "dm" ? null : r.channel_id],
      ["Model", r.model_used],
      ["Latency", r.latency_ms != null ? `${(r.latency_ms / 1000).toFixed(1)}s` : null],
      ["Escalated", r.escalated ? "yes" : null],
      ["Guard", guardLabel(r.metadata)],
    ]),
  };
}

export type RawInputRow = {
  id: string;
  updated_at: string;
  source_type: string;
  source_tag: string | null;
  title: string | null;
  original_filename: string | null;
  status: string;
  error: string | null;
  chunk_count: number | null;
};

const INGEST_STATUS: Record<string, EventStatus> = { indexed: "ok", processed: "ok", failed: "error", pending: "pending", processing: "pending" };
const INGEST_WHERE: Record<string, string> = {
  voice_note: "Ingestion · voice note transcription",
  text_file: "Ingestion · file upload",
  manual: "Ingestion · pasted text",
  slack: "Ingestion · Slack import",
};

export function ingestionEvent(r: RawInputRow): PlatformEvent {
  const status = INGEST_STATUS[r.status] ?? "pending";
  return {
    id: `raw_inputs:${r.id}`,
    at: r.updated_at,
    source: "ingestion",
    where: INGEST_WHERE[r.source_type] ?? "Ingestion",
    action: status === "ok" ? "Indexed into knowledge base" : status === "error" ? "Processing failed" : "Processing",
    status,
    summary: clean(r.title || r.original_filename) || "(untitled source)",
    detail: status === "error" ? safeStoredError(r.error) : null,
    meta: meta([
      ["Tag", r.source_tag],
      ["Chunks", status === "ok" ? r.chunk_count : null],
    ]),
  };
}

export type IntegrationRow = {
  id: string;
  name: string;
  provider: string;
  last_test_status: string;
  last_test_message: string | null;
  last_tested_at: string | null;
};

const LLM_PROVIDERS = new Set(["gemini", "groq", "openai_compatible"]);

/** Only integrations that were actually tested produce an event. */
export function integrationEvent(r: IntegrationRow): PlatformEvent | null {
  if (!r.last_tested_at) return null;
  const status: EventStatus = r.last_test_status === "ok" ? "ok" : r.last_test_status === "error" ? "error" : "pending";
  return {
    id: `external_integrations:${r.id}`,
    at: r.last_tested_at,
    source: r.provider === "slack" ? "slack" : LLM_PROVIDERS.has(r.provider) ? "llm" : "admin",
    where: `Connection test · ${clean(r.name, 60)}`,
    action: status === "ok" ? "Connection OK" : status === "error" ? "Connection failed" : "Connection test",
    status,
    summary: `${clean(r.name, 60)} (${clean(r.provider, 30)})`,
    detail: status === "error" ? safeStoredError(r.last_test_message) : clean(r.last_test_message, 300) || null,
    meta: meta([["Provider", r.provider]]),
  };
}

export type RuleRow = {
  id: string;
  title: string;
  status: string;
  slack_log_id: string | null;
  raw_input_id: string | null;
  reviewed_at: string | null;
  updated_at: string;
};

export function ruleEvent(r: RuleRow): PlatformEvent {
  const origin = r.slack_log_id ? "learned from Slack" : r.raw_input_id ? "extracted from a document" : "added manually";
  const reviewed = r.status === "approved" || r.status === "rejected";
  return {
    id: `knowledge_rules:${r.id}`,
    at: (reviewed && r.reviewed_at) || r.updated_at,
    source: "admin",
    where: "Rules · review queue",
    action: r.status === "approved" ? "Rule approved" : r.status === "rejected" ? "Rule rejected" : "Rule waiting for review",
    status: r.status === "approved" ? "ok" : r.status === "rejected" ? "skipped" : "pending",
    summary: clean(r.title) || "(untitled rule)",
    detail: null,
    meta: meta([["Origin", origin]]),
  };
}

export type LiveUpdateRow = { id: string; title: string; is_active: boolean; expires_at: string | null; updated_at: string };

export function liveUpdateEvent(r: LiveUpdateRow, now = Date.now()): PlatformEvent {
  const expired = !!r.expires_at && Date.parse(r.expires_at) <= now;
  return {
    id: `live_updates:${r.id}`,
    at: r.updated_at,
    source: "admin",
    where: "Live updates",
    action: !r.is_active ? "Update turned off" : expired ? "Update expired" : "Update live",
    status: r.is_active && !expired ? "ok" : "skipped",
    summary: clean(r.title) || "(untitled update)",
    detail: null,
    meta: meta([["Expires", r.expires_at ? new Date(r.expires_at).toISOString().slice(0, 16).replace("T", " ") + " UTC" : null]]),
  };
}

export type PersonaRow = { id: string; name: string; version: number; is_active: boolean; updated_at: string };

export function personaEvent(r: PersonaRow): PlatformEvent {
  return {
    id: `persona_config:${r.id}`,
    at: r.updated_at,
    source: "admin",
    where: "Persona & guardrails",
    action: r.is_active ? "Persona active" : "Persona saved (inactive)",
    status: "ok",
    summary: `${clean(r.name, 80)} v${r.version}`,
    detail: null,
    meta: [],
  };
}

// ------------------------------------------------------------------ merge + filter

/** Newest first; drops rows with an unparseable timestamp; capped. */
export function mergeEvents(groups: (PlatformEvent | null)[][]): PlatformEvent[] {
  return groups
    .flat()
    .filter((e): e is PlatformEvent => !!e && !Number.isNaN(Date.parse(e.at)))
    .sort((a, b) => Date.parse(b.at) - Date.parse(a.at))
    .slice(0, MAX_EVENTS);
}

/** Search runs over already-redacted text, so it can never be used to probe for secret values. */
export function filterEvents(events: PlatformEvent[], q: PlatformLogQuery): PlatformEvent[] {
  const needle = q.q?.toLowerCase();
  return events.filter(
    (e) =>
      (!q.source || e.source === q.source) &&
      (!q.status || e.status === q.status) &&
      (!needle ||
        [e.where, e.action, e.summary, e.detail ?? "", ...e.meta.map(([, v]) => v)].some((s) => s.toLowerCase().includes(needle))),
  );
}
