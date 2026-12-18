import "server-only";
import { setTimeout as sleep } from "node:timers/promises";
import { getSecret, getSettings } from "@/lib/config";
import { createAdminClient } from "@/lib/supabase/admin";
import { answerQuestion, createLimiter } from "../rag/core.ts";
import { createRagDeps } from "../rag/deps.ts";
import type { QueuedRow, SlackDeps, SlackThreadMessage } from "./core.ts";

/** Real wiring (service role). Only reached after the Slack signature is verified. */

const POST_TIMEOUT_MS = 10_000;
const HISTORY_FETCH = 200; // replies come oldest first (one page); toHistory keeps the last few
const limiter = createLimiter(5, 60_000); // per Slack user, per instance

/** GET a Slack conversations.* read method; returns its messages or throws (no token in the error). */
async function readMessages(method: "conversations.replies" | "conversations.history", params: Record<string, string>): Promise<SlackThreadMessage[]> {
  const res = await fetch(`https://slack.com/api/${method}?${new URLSearchParams(params)}`, {
    headers: { Authorization: `Bearer ${await getSecret("slack", "bot_token")}` },
    signal: AbortSignal.timeout(POST_TIMEOUT_MS),
    cache: "no-store",
  });
  const body = (await res.json().catch(() => null)) as { ok?: boolean; messages?: SlackThreadMessage[]; error?: string } | null;
  if (!body?.ok || !Array.isArray(body.messages)) throw new Error(`Slack ${method} failed: ${String(body?.error ?? res.status).slice(0, 80)}`);
  return body.messages;
}

function fail(op: string, message: string): never {
  throw new Error(`Database ${op} failed: ${message}`);
}

export function createSlackDeps(): SlackDeps {
  const db = createAdminClient();
  return {
    async insertQueued(q, replyDueIso) {
      const { data, error } = await db
        .from("slack_logs")
        .upsert(
          {
            event_id: q.eventId,
            channel_id: q.channelId,
            channel_type: q.channelType,
            user_id: q.userId,
            thread_ts: q.threadTs,
            message_ts: q.messageTs,
            trigger: q.trigger,
            user_message: q.text.slice(0, 4000),
            status: "queued",
            reply_due_at: replyDueIso,
          },
          { onConflict: "event_id", ignoreDuplicates: true },
        )
        .select("id");
      // 23505 = the same message arrived under another event_id (app_mention + message.*).
      if (error) return error.code === "23505" ? null : fail("insert", error.message);
      return (data?.[0]?.id as string | undefined) ?? null;
    },

    async updateIfQueued(id, patch) {
      const { data, error } = await db.from("slack_logs").update(patch).eq("id", id).eq("status", "queued").select("id");
      if (error) fail("update", error.message);
      return (data?.length ?? 0) > 0;
    },

    async claimForPost(id) {
      const { data, error } = await db
        .from("slack_logs")
        .update({ status: "responded" })
        .eq("id", id)
        .eq("status", "queued")
        .select("bot_response");
      if (error) fail("claim", error.message);
      return (data?.[0]?.bot_response as string | undefined) ?? null;
    },

    async update(id, patch) {
      const { error } = await db.from("slack_logs").update(patch).eq("id", id);
      if (error) fail("update", error.message);
    },

    async markHumanHandled(channelId, threadTs, text) {
      const { data, error } = await db
        .from("slack_logs")
        .update({ status: "human_handled", human_reply: text })
        .eq("channel_id", channelId)
        .eq("thread_ts", threadTs)
        .eq("trigger", "mention")
        .eq("status", "queued")
        .select("id");
      if (error) fail("update", error.message);
      return data?.length ?? 0;
    },

    async listQueuedBefore(beforeIso) {
      const { data, error } = await db
        .from("slack_logs")
        .select("id, channel_id, thread_ts, message_ts, trigger, bot_response, reply_due_at")
        .eq("status", "queued")
        .lt("created_at", beforeIso)
        .in("trigger", ["mention", "dm"])
        .order("created_at")
        .limit(200);
      if (error) fail("read", error.message);
      return (data ?? []) as QueuedRow[];
    },

    getThreadMessages: (channel, threadTs) => readMessages("conversations.replies", { channel, ts: threadTs, limit: String(HISTORY_FETCH) }),
    getRecentMessages: (channel, limit) => readMessages("conversations.history", { channel, limit: String(limit) }),

    answer: (question, history) => answerQuestion(createRagDeps(), { question, history }),

    async post(channel, threadTs, text) {
      const res = await fetch("https://slack.com/api/chat.postMessage", {
        method: "POST",
        headers: { "Content-Type": "application/json; charset=utf-8", Authorization: `Bearer ${await getSecret("slack", "bot_token")}` },
        body: JSON.stringify({ channel, text, ...(threadTs ? { thread_ts: threadTs } : {}), unfurl_links: false, unfurl_media: false }),
        signal: AbortSignal.timeout(POST_TIMEOUT_MS),
        cache: "no-store",
      });
      const body = (await res.json().catch(() => null)) as { ok?: boolean; ts?: string; error?: string } | null;
      if (!body?.ok || !body.ts) throw new Error(`Slack chat.postMessage failed: ${String(body?.error ?? res.status).slice(0, 80)}`);
      return body.ts;
    },

    getSettings: () => getSettings("slack"),

    allow(userId) {
      const release = limiter.acquire(userId);
      if (typeof release === "string") return false;
      release(); // limit by count only; concurrent questions from one user are fine
      return true;
    },

    sleep: (ms) => sleep(ms),
    now: () => Date.now(),
  };
}
