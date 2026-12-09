import type { KnowledgeStatus, SourceType } from "./knowledge/schema.ts";
import type { PublicIntegration, RuntimeSettings } from "./settings-schema.ts";

/**
 * Pure core of the Command Center: turns settled query results into display data.
 * A count is `null` when its query failed or the table is missing (supabase-js
 * returns `count: null, error: null` for a missing table on head requests).
 */

export type Count = number | null;

type CountResult = { count: number | null; error: unknown };
type RowResult<T> = { data: T | null; error: unknown };

export type RecentSource = {
  id: string;
  title: string;
  source_type: SourceType;
  status: KnowledgeStatus;
  chunk_count: number;
  created_at: string;
};

export type Settled = {
  kbTotal: PromiseSettledResult<CountResult>;
  kbIndexed: PromiseSettledResult<CountResult>;
  kbInFlight: PromiseSettledResult<CountResult>;
  kbFailed: PromiseSettledResult<CountResult>;
  vecTotal: PromiseSettledResult<CountResult>;
  vecManual: PromiseSettledResult<CountResult>;
  vecText: PromiseSettledResult<CountResult>;
  vecVoice: PromiseSettledResult<CountResult>;
  rulesApproved: PromiseSettledResult<CountResult>;
  rulesPending: PromiseSettledResult<CountResult>;
  live: PromiseSettledResult<CountResult>;
  slackLogs: PromiseSettledResult<CountResult>;
  persona: PromiseSettledResult<RowResult<{ name: string; version: number; guardrails: unknown }>>;
  recent: PromiseSettledResult<RowResult<RecentSource[]>>;
  slackRecent: PromiseSettledResult<RowResult<SlackLogRow[]>>;
};

/** Only these Slack log columns are ever read for the Overview — never `error` or bot internals. */
export type SlackLogRow = {
  id: string;
  created_at: string;
  trigger: string | null;
  user_message: string | null;
  status: string;
  escalated: boolean | null;
};

export type PulseStatus = "replied" | "escalated" | "skipped" | "waiting" | "human" | "failed";
export type SlackPulse = { id: string; created_at: string; where: "DM" | "Channel"; preview: string; status: PulseStatus };

export type Attention = { id: "failed" | "rules" | "gemini" | "slack"; tone: "error" | "warn"; text: string; cta: string; href: string };

export type StageState = "live" | "attention" | "next" | "planned";
export type Stage = { id: "2A" | "2B" | "2C" | "3B"; title: string; tech: string | null; state: StageState; detail: string | null };

export type Overview = {
  kb: { total: Count; indexed: Count; inFlight: Count; failed: Count };
  vectors: { total: Count; byType: { manual: Count; text_file: Count; voice_note: Count }; model: string; dims: number };
  rules: { approved: Count; pending: Count };
  persona: { name: string | null; version: number | null; guardrails: number; liveUpdates: number };
  slack: { handle: string | null; channelMin: number; dmMin: number; dm: boolean; mention: boolean };
  integrations: PublicIntegration[];
  runtime: RuntimeSettings;
  recent: RecentSource[];
  slackRecent: SlackPulse[];
  stages: Stage[];
  attention: Attention[];
};

const PREVIEW_CHARS = 90;

/** Slack log row → display-safe pulse item (plain text preview, coarse status; no error/bot internals). */
export function toPulse(r: SlackLogRow): SlackPulse {
  const text = (r.user_message ?? "")
    .replace(/<@[A-Z0-9]+>/g, "@…") // user mentions
    .replace(/<#[A-Z0-9]+\|?([^>]*)>/g, (_m, name: string) => (name ? `#${name}` : "#channel"))
    .replace(/<(https?:[^|>]+)\|?([^>]*)>/g, (_m, url: string, label: string) => label || url)
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim();
  const preview = text.length > PREVIEW_CHARS ? `${text.slice(0, PREVIEW_CHARS - 1).trimEnd()}…` : text || "(no text)";
  const status: PulseStatus = r.escalated
    ? "escalated"
    : r.status === "responded"
      ? "replied"
      : r.status === "skipped"
        ? "skipped"
        : r.status === "queued"
          ? "waiting"
          : r.status === "human_handled"
            ? "human"
            : "failed";
  return { id: r.id, created_at: r.created_at, where: r.trigger === "dm" ? "DM" : "Channel", preview, status };
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** What needs the admin right now, most severe first. Empty = all clear. */
export function attention(i: { failed: Count; pendingRules: Count; gemini?: PublicIntegration; slack?: PublicIntegration }): Attention[] {
  const out: Attention[] = [];
  const down = (x?: PublicIntegration) => !x || !x.enabled || x.last_test_status === "error";
  if (down(i.gemini)) {
    out.push({
      id: "gemini",
      tone: "error",
      text: !i.gemini?.enabled ? "Google Gemini is switched off — new knowledge can't be indexed or answered" : "Google Gemini failed its last connection test",
      cta: "Fix in Settings",
      href: "/admin/settings",
    });
  }
  if (i.failed) {
    out.push({ id: "failed", tone: "error", text: `${plural(i.failed, "knowledge source", "knowledge sources")} failed to index`, cta: "Review sources", href: "/admin/knowledge" });
  }
  if (down(i.slack)) {
    out.push({
      id: "slack",
      tone: "warn",
      text: !i.slack?.enabled ? "The Slack bot is switched off — it won't reply to the team" : "The Slack bot failed its last connection test",
      cta: "Fix in Settings",
      href: "/admin/settings",
    });
  }
  if (i.pendingRules) {
    out.push({ id: "rules", tone: "warn", text: `${plural(i.pendingRules, "rule", "rules")} waiting for approval`, cta: "Review now", href: "/admin/knowledge" });
  }
  return out;
}

export function countOf(r: CountResult): Count {
  return r.error || typeof r.count !== "number" ? null : r.count;
}

function settledCount(r: PromiseSettledResult<CountResult>): Count {
  return r.status === "fulfilled" ? countOf(r.value) : null;
}

function settledRows<T>(r: PromiseSettledResult<RowResult<T>>): T | null {
  return r.status === "fulfilled" && !r.value.error ? r.value.data : null;
}

export function stages(i: {
  geminiOn: boolean;
  indexed: Count;
  failed: Count;
  pendingRules: Count;
  slackHandle: string | null;
  slackOn: boolean;
  slackLogs: Count;
  channelMin: number;
  dmMin: number;
}): Stage[] {
  let state: StageState = "live";
  let detail: string | null = null;
  if (!i.geminiOn) [state, detail] = ["attention", "Gemini is switched off — new knowledge can't be indexed"];
  else if (i.failed) [state, detail] = ["attention", `${i.failed} ${i.failed === 1 ? "source" : "sources"} failed — open Knowledge base`];
  else if (i.indexed === null) [state, detail] = ["attention", "Counts unavailable right now"];
  else if (i.indexed === 0) [state, detail] = ["attention", "No knowledge added yet"];

  const grace = `waits ${i.channelMin}m in channels / ${i.dmMin}m in DMs`;
  return [
    { id: "2A", title: "Knowledge Ingestion", tech: null, state, detail },
    {
      id: "2B",
      title: "Rule Approval",
      tech: null,
      state: "live",
      detail: i.pendingRules ? `${i.pendingRules} ${i.pendingRules === 1 ? "rule" : "rules"} waiting for review` : null,
    },
    { id: "2C", title: "Persona & Guardrails", tech: null, state: "live", detail: null },
    {
      id: "3B",
      title: "Slack Live Bot",
      tech: i.slackHandle ? `${i.slackHandle} · ${grace}` : grace,
      state: i.slackOn ? "live" : "attention",
      detail: !i.slackOn
        ? "Slack integration is switched off — enable it in Settings"
        : i.slackLogs
          ? `${i.slackLogs} ${i.slackLogs === 1 ? "conversation" : "conversations"} logged`
          : null,
    },
  ];
}

export function assemble(s: Settled, ctx: { integrations: PublicIntegration[]; runtime: RuntimeSettings }): Overview {
  const persona = settledRows(s.persona);
  const slackIntegration = ctx.integrations.find((i) => i.slug === "slack");
  const botUser = slackIntegration?.last_test_details?.bot_user;
  const handle = typeof botUser === "string" && botUser ? `@${botUser}` : null;
  const rules = { approved: settledCount(s.rulesApproved), pending: settledCount(s.rulesPending) };
  const kb = { total: settledCount(s.kbTotal), indexed: settledCount(s.kbIndexed), inFlight: settledCount(s.kbInFlight), failed: settledCount(s.kbFailed) };
  const slack = {
    handle,
    channelMin: ctx.runtime.slack.grace_window_channel_minutes,
    dmMin: ctx.runtime.slack.grace_window_dm_minutes,
    dm: ctx.runtime.slack.dm_enabled,
    mention: ctx.runtime.slack.mention_enabled,
  };

  return {
    kb,
    vectors: {
      total: settledCount(s.vecTotal),
      byType: { manual: settledCount(s.vecManual), text_file: settledCount(s.vecText), voice_note: settledCount(s.vecVoice) },
      model: ctx.runtime.embedding.model,
      dims: ctx.runtime.embedding.dimensions,
    },
    rules,
    persona: {
      name: persona?.name ?? null,
      version: persona?.version ?? null,
      guardrails: Array.isArray(persona?.guardrails) ? persona.guardrails.length : 0,
      liveUpdates: settledCount(s.live) ?? 0,
    },
    slack,
    integrations: ctx.integrations,
    runtime: ctx.runtime,
    recent: settledRows(s.recent) ?? [],
    slackRecent: (s.slackRecent ? (settledRows(s.slackRecent) ?? []) : []).map(toPulse),
    attention: attention({
      failed: kb.failed,
      pendingRules: rules.pending,
      gemini: ctx.integrations.find((i) => i.slug === "gemini"),
      slack: slackIntegration,
    }),
    stages: stages({
      geminiOn: Boolean(ctx.integrations.find((i) => i.slug === "gemini")?.enabled),
      indexed: kb.indexed,
      failed: kb.failed,
      pendingRules: rules.pending,
      slackHandle: handle,
      slackOn: Boolean(slackIntegration?.enabled),
      slackLogs: settledCount(s.slackLogs),
      channelMin: slack.channelMin,
      dmMin: slack.dmMin,
    }),
  };
}

export function compact(n: Count): string {
  if (n === null) return "—";
  if (n < 1000) return String(n);
  if (n < 1_000_000) return `${(n / 1000).toFixed(1).replace(/\.0$/, "")}k`;
  return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, "")}M`;
}

/** Share of `part` in `total` as a whole percent; 0 when either is unknown or zero. */
export function pct(part: Count, total: Count): number {
  if (!part || !total) return 0;
  return Math.round((part / total) * 100);
}
