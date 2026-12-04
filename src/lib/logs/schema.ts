import { z } from "zod";

/** Slack log types + filters. No I/O — safe on server and client. */

export const LOG_STATUSES = ["queued", "responded", "human_handled", "skipped", "error"] as const;
export type LogStatus = (typeof LOG_STATUSES)[number];
export const PAGE_SIZE = 50;

export const logQuerySchema = z
  .object({
    status: z.enum(LOG_STATUSES).optional(),
    before: z.iso.datetime({ offset: true }).optional(),
  })
  .strict();

export type SlackLog = {
  id: string;
  created_at: string;
  channel_id: string | null;
  trigger: "mention" | "dm" | "channel" | null;
  user_id: string | null;
  user_message: string | null;
  bot_response: string | null;
  human_reply: string | null;
  status: string;
  skip_reason: string | null;
  error: string | null;
  escalated: boolean;
  citations: { ref: string; sourceTitle: string | null }[];
  model_used: string | null;
  latency_ms: number | null;
  learned_rule_id: string | null;
};

/** Bot replies are stored Slack-escaped; undo it for display / learning (React escapes on render). */
export const unescapeSlack = (s: string) => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
