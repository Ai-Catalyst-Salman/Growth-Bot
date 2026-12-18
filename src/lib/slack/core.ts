import { createHmac, timingSafeEqual } from "node:crypto";
import { redactHighRisk, redactPii } from "../guardrails.ts";
import { friendlyError } from "../knowledge/pipeline.ts";
import type { HistoryTurn, RagResult } from "../rag/schema.ts";
import { MAX_HISTORY, MAX_HISTORY_TEXT, ragQuestionSchema } from "../rag/schema.ts";
import { clean } from "../rules/schema.ts";
import type { SlackSettings } from "../settings-schema.ts";

/**
 * Stage 3B Slack bot. Pure logic; all I/O goes through SlackDeps (deps.ts).
 * Every request is signature-checked; Slack text is untrusted (RAG fences it);
 * replies are escaped so the bot can never ping @channel/@here/users.
 * Redaction: the asker's message and errors are stored PII-redacted; the bot reply and the
 * Growth Head's reply keep business contacts (they feed posting/learning) but lose secrets and IDs.
 */

export const MAX_BODY_BYTES = 64 * 1024;
export const MAX_SKEW_S = 5 * 60;

/** Slack v0 signing: HMAC-SHA256("v0:{ts}:{body}"), constant-time compare, ±5 min replay window. */
export function verifySlackSignature(o: { secret: string; timestamp: string | null; signature: string | null; body: string; nowS: number }): boolean {
  if (!o.secret || !o.timestamp || !o.signature || !/^\d{1,12}$/.test(o.timestamp)) return false;
  if (Math.abs(o.nowS - Number(o.timestamp)) > MAX_SKEW_S) return false;
  if (!/^v0=[0-9a-f]{64}$/.test(o.signature)) return false;
  const expected = Buffer.from(`v0=${createHmac("sha256", o.secret).update(`v0:${o.timestamp}:${o.body}`).digest("hex")}`);
  const given = Buffer.from(o.signature);
  return given.length === expected.length && timingSafeEqual(given, expected);
}

type SlackEvent = {
  type?: string;
  subtype?: string;
  user?: string;
  bot_id?: string;
  text?: string;
  channel?: string;
  channel_type?: string;
  ts?: string;
  thread_ts?: string;
};

export type Question = {
  eventId: string;
  channelId: string;
  channelType: "channel" | "group" | "im";
  userId: string;
  text: string;
  messageTs: string;
  threadTs: string; // the thread the bot replies in
  trigger: "mention" | "dm";
};

export type Action =
  | { kind: "challenge"; challenge: string }
  | { kind: "ignore"; reason: string }
  | { kind: "question"; q: Question }
  | { kind: "human_reply"; channelId: string; threadTs: string; text: string };

const ID = /^[A-Z0-9]{6,}$/;
const TS = /^\d{1,12}\.\d{1,8}$/;

/** Removes the leading/inline bot mention token(s). */
export const stripMentions = (s: string) => s.replace(/<@[A-Z0-9]+(\|[^>]*)?>/g, " ").trim();

/** Decides what an (already signature-verified) Slack payload means. Never throws. */
export function routeEvent(payload: unknown, settings: SlackSettings): Action {
  const p = payload as { type?: string; challenge?: unknown; event_id?: unknown; event?: SlackEvent; authorizations?: { user_id?: string }[] } | null;
  if (p?.type === "url_verification") {
    return typeof p.challenge === "string" && p.challenge.length <= 200 ? { kind: "challenge", challenge: p.challenge } : { kind: "ignore", reason: "bad challenge" };
  }
  if (p?.type !== "event_callback" || !p.event || typeof p.event_id !== "string") return { kind: "ignore", reason: "not an event" };
  const e = p.event;
  const botUserId = p.authorizations?.[0]?.user_id;
  if (e.bot_id || e.subtype || !e.user || (botUserId && e.user === botUserId)) return { kind: "ignore", reason: "bot, self or system message" };
  if (typeof e.text !== "string" || !e.channel || !ID.test(e.channel) || !ID.test(e.user) || !e.ts || !TS.test(e.ts)) return { kind: "ignore", reason: "malformed" };
  if (e.thread_ts && !TS.test(e.thread_ts)) return { kind: "ignore", reason: "malformed" };

  const isDm = e.channel_type === "im" || (e.type === "message" && e.channel.startsWith("D"));
  const allowed = !settings.allowed_channel_ids.length || settings.allowed_channel_ids.includes(e.channel);
  const base = { eventId: p.event_id.slice(0, 64), channelId: e.channel, userId: e.user, text: stripMentions(e.text), messageTs: e.ts, threadTs: e.thread_ts ?? e.ts };

  if (e.type === "app_mention") {
    if (isDm || !settings.mention_enabled) return { kind: "ignore", reason: "mentions disabled" };
    if (!allowed) return { kind: "ignore", reason: "channel not allowed" };
    return { kind: "question", q: { ...base, channelType: e.channel.startsWith("G") ? "group" : "channel", trigger: "mention" } };
  }
  if (e.type !== "message") return { kind: "ignore", reason: "unsupported event" };
  if (isDm) {
    if (!settings.dm_enabled) return { kind: "ignore", reason: "DMs disabled" };
    return { kind: "question", q: { ...base, channelType: "im", trigger: "dm" } };
  }
  // Channel message: only used to spot the Growth Head answering a queued thread.
  // A message that mentions the bot is a question (handled via app_mention), not an override.
  const mentionsBot = botUserId ? e.text.includes(`<@${botUserId}`) : false;
  if (e.thread_ts && settings.growth_head_user_id && e.user === settings.growth_head_user_id && !mentionsBot) {
    return { kind: "human_reply", channelId: e.channel, threadTs: e.thread_ts, text: e.text.slice(0, 4000) };
  }
  return { kind: "ignore", reason: "plain channel message" };
}

/** Plain text for Slack: secrets + high-risk IDs redacted, & < > escaped (no <!channel>, <@U…>, links). */
export const toSlackText = (s: string) => redactHighRisk(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

export function formatReply(r: Pick<RagResult, "answer" | "citations">): string {
  return toSlackText(r.answer).slice(0, 3900);
}

/** A message as returned by Slack conversations.replies (only the fields we read). */
export type SlackThreadMessage = { ts?: string; user?: string; bot_id?: string; subtype?: string; text?: string };

const unescapeSlack = (s: string) => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");

/**
 * Earlier thread messages → model history: only messages before `beforeTs`, user + bot turns,
 * mentions stripped, secrets/high-risk IDs redacted, each capped, last MAX_HISTORY kept.
 */
export function toHistory(messages: SlackThreadMessage[], beforeTs: string): HistoryTurn[] {
  const out: HistoryTurn[] = [];
  // conversations.replies is oldest-first, conversations.history newest-first: normalise.
  const ordered = [...messages].sort((a, b) => Number(a.ts ?? 0) - Number(b.ts ?? 0));
  for (const m of ordered) {
    if (!m.ts || !TS.test(m.ts) || Number(m.ts) >= Number(beforeTs) || typeof m.text !== "string") continue;
    if (m.subtype && m.subtype !== "bot_message") continue;
    const text = clean(redactHighRisk(stripMentions(unescapeSlack(m.text)))).slice(0, MAX_HISTORY_TEXT).trim();
    if (text) out.push({ role: m.bot_id ? "assistant" : "user", text });
  }
  return out.slice(-MAX_HISTORY);
}

export type LogPatch = Record<string, unknown>;

export type QueuedRow = {
  id: string;
  channel_id: string;
  thread_ts: string;
  message_ts: string;
  trigger: "mention" | "dm";
  bot_response: string | null;
  reply_due_at: string | null;
};

export type SlackDeps = {
  /** Inserts a queued log; returns its id, or null if this event/message was already logged. */
  insertQueued(q: Question, replyDueIso: string): Promise<string | null>;
  /** Updates a log only while it is still queued; true if it was. */
  updateIfQueued(id: string, patch: LogPatch): Promise<boolean>;
  /** queued → responded (atomic); returns the reply text if this caller won the claim. */
  claimForPost(id: string): Promise<string | null>;
  update(id: string, patch: LogPatch): Promise<void>;
  /** queued → human_handled for every queued mention in this thread; returns rows changed. */
  markHumanHandled(channelId: string, threadTs: string, text: string): Promise<number>;
  /** Rows still queued that were created before `beforeIso` (i.e. by a previous server process). */
  listQueuedBefore(beforeIso: string): Promise<QueuedRow[]>;
  /** Raw messages of a thread (oldest first). May throw; callers treat failure as "no history". */
  getThreadMessages(channelId: string, threadTs: string): Promise<SlackThreadMessage[]>;
  /** Most recent top-level messages of a channel/DM (conversations.history). May throw. */
  getRecentMessages(channelId: string, limit: number): Promise<SlackThreadMessage[]>;
  answer(question: string, history?: HistoryTurn[]): Promise<RagResult>;
  post(channelId: string, threadTs: string | null, text: string): Promise<string>;
  getSettings(): Promise<SlackSettings>;
  allow(userId: string): boolean;
  sleep(ms: number): Promise<void>;
  now(): number;
};

const safeError = (err: unknown) => redactPii(friendlyError(err)).slice(0, 500);

/**
 * Earlier conversation for this question: the thread's replies, or for a top-level DM the recent DM
 * messages (1-on-1 chat memory). [] for a new channel thread or if Slack can't be read.
 */
export async function getThreadHistory(deps: SlackDeps, q: Question): Promise<HistoryTurn[]> {
  const topLevel = q.threadTs === q.messageTs;
  if (topLevel && q.trigger !== "dm") return [];
  try {
    const messages = topLevel
      ? await deps.getRecentMessages(q.channelId, MAX_HISTORY + 1) // +1: the current message is dropped by toHistory
      : await deps.getThreadMessages(q.channelId, q.threadTs);
    return toHistory(messages, q.messageTs);
  } catch (err) {
    console.error("[slack] thread history unavailable:", safeError(err));
    return [];
  }
}

/** Background job for one question. Never throws: outcomes are recorded on the log row. */
export async function handleQuestion(deps: SlackDeps, q: Question): Promise<void> {
  const started = deps.now();
  const settings = await deps.getSettings();
  const minutes = q.trigger === "dm" ? settings.grace_window_dm_minutes : settings.grace_window_channel_minutes;
  const due = started + minutes * 60_000;
  const id = await deps.insertQueued({ ...q, text: redactPii(q.text) }, new Date(due).toISOString());
  if (!id) return; // duplicate delivery

  try {
    if (!deps.allow(q.userId)) {
      await deps.update(id, { status: "skipped", skip_reason: "rate_limited" });
      return;
    }
    const parsed = ragQuestionSchema.safeParse({ question: q.text });
    if (!parsed.success) {
      await deps.update(id, { status: "skipped", skip_reason: "invalid_question" });
      return;
    }
    const history = await getThreadHistory(deps, q);
    const r = await deps.answer(parsed.data.question, history);
    const stillQueued = await deps.updateIfQueued(id, {
      bot_response: formatReply(r),
      citations: r.citations,
      escalated: r.escalated,
      model_used: r.modelUsed,
      latency_ms: r.latencyMs,
      metadata: { guard: r.guard },
    });
    if (!stillQueued) return; // Growth Head already answered

    await postWhenDue(deps, id, { channelId: q.channelId, threadTs: q.threadTs, messageTs: q.messageTs, trigger: q.trigger }, due, started);
  } catch (err) {
    console.error("[slack] question failed:", safeError(err));
    await deps.update(id, { status: "error", error: safeError(err) }).catch(() => {});
  }
}

type Target = { channelId: string; threadTs: string; messageTs: string; trigger: "mention" | "dm" };

/** Sleeps until `due`, then posts only if the queued → responded claim wins. */
async function postWhenDue(deps: SlackDeps, id: string, t: Target, due: number, started: number | null): Promise<void> {
  const wait = due - deps.now();
  if (wait > 0) await deps.sleep(wait);
  const text = await deps.claimForPost(id);
  if (text === null) return; // Growth Head answered during the window

  // Top-level DMs get an inline reply; everything else replies in its thread.
  const inline = t.trigger === "dm" && t.threadTs === t.messageTs;
  const ts = await deps.post(t.channelId, inline ? null : t.threadTs, text);
  await deps.update(id, started === null ? { posted_ts: ts } : { posted_ts: ts, latency_ms: deps.now() - started });
}

export const INTERRUPTED = "Interrupted by a server restart before an answer was ready";

/**
 * Run once at server start (not awaited): grace-window waits die with the old process.
 * Drafted answers are posted at their due time (now, if overdue); undrafted ones are marked error.
 * Only rows created before this boot are touched, so live requests are never raced.
 */
export async function recoverQueued(deps: SlackDeps, bootMs: number): Promise<void> {
  let rows: QueuedRow[];
  try {
    rows = await deps.listQueuedBefore(new Date(bootMs).toISOString());
  } catch (err) {
    console.error("[slack] recovery failed:", safeError(err));
    return;
  }
  await Promise.all(
    rows.map(async (r) => {
      try {
        if (!r.bot_response) {
          await deps.updateIfQueued(r.id, { status: "error", error: INTERRUPTED });
          return;
        }
        const due = r.reply_due_at ? Date.parse(r.reply_due_at) : 0;
        await postWhenDue(deps, r.id, { channelId: r.channel_id, threadTs: r.thread_ts, messageTs: r.message_ts, trigger: r.trigger }, Number.isFinite(due) ? due : 0, null);
      } catch (err) {
        console.error("[slack] recovery post failed:", safeError(err));
        await deps.update(r.id, { status: "error", error: safeError(err) }).catch(() => {});
      }
    }),
  );
  if (rows.length) console.log(`[slack] recovered ${rows.length} queued ${rows.length === 1 ? "reply" : "replies"} after restart`);
}

export async function handleHumanReply(deps: SlackDeps, a: Extract<Action, { kind: "human_reply" }>): Promise<void> {
  try {
    await deps.markHumanHandled(a.channelId, a.threadTs, redactHighRisk(a.text));
  } catch (err) {
    console.error("[slack] override failed:", safeError(err));
  }
}
