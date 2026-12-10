import "server-only";
import { createAdminClient } from "@/lib/supabase/admin";
import { createRuleDeps } from "../rules/deps.ts";
import { redactLog, type LearnDeps } from "./core.ts";
import { PAGE_SIZE, type logQuerySchema, type SlackLog } from "./schema.ts";
import type { z } from "zod";

/** Real wiring (service role — callers must have checked admin first). */

const LOG_COLS =
  "id, created_at, channel_id, trigger, user_id, user_message, bot_response, human_reply, status, skip_reason, error, escalated, citations, model_used, latency_ms, learned_rule_id";

function fail(op: string, message: string): never {
  throw new Error(`Database ${op} failed: ${message}`);
}

export async function listLogs(q: z.infer<typeof logQuerySchema>): Promise<SlackLog[]> {
  let query = createAdminClient().from("slack_logs").select(LOG_COLS).order("created_at", { ascending: false }).limit(PAGE_SIZE);
  if (q.status) query = query.eq("status", q.status);
  if (q.before) query = query.lt("created_at", q.before);
  const { data, error } = await query;
  if (error) fail("read", error.message);
  return ((data ?? []) as SlackLog[]).map(redactLog);
}

export function createLearnDeps(): LearnDeps {
  const db = createAdminClient();
  return {
    async getLog(id) {
      const { data, error } = await db.from("slack_logs").select("user_message, bot_response, human_reply, learned_rule_id").eq("id", id).maybeSingle();
      if (error) fail("read", error.message);
      return data;
    },

    generate: createRuleDeps().generate,

    async insertPendingRules(logId, rules, userId) {
      const ids: string[] = [];
      for (const r of rules) {
        const { data, error } = await db
          .from("knowledge_rules")
          .insert({ ...r, status: "pending", priority: 0, slack_log_id: logId, created_by: userId })
          .select("id")
          .single();
        if (error?.code === "23505") continue; // same rule already exists (any status)
        if (error) fail("rule write", error.message);
        ids.push(data.id as string);
      }
      return ids;
    },

    async markLearned(logId, ruleId) {
      const { data, error } = await db.from("slack_logs").update({ learned_rule_id: ruleId }).eq("id", logId).is("learned_rule_id", null).select("id");
      if (error) fail("update", error.message);
      return (data?.length ?? 0) > 0;
    },
  };
}
