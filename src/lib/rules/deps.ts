import "server-only";
import { getSecret, getSettings } from "@/lib/config";
import { createAdminClient } from "@/lib/supabase/admin";
import { generateJson } from "../knowledge/providers.ts";
import { UserError } from "../knowledge/pipeline.ts";
import { ruleHash, withFallback, type RuleDeps } from "./core.ts";
import { PRIORITY, type manualRuleSchema, type reviewSchema, type Rule, type RuleStatus } from "./schema.ts";
import type { z } from "zod";

/** Real wiring (service role — callers must have checked admin first). */

const EXTRACTION_TEMPERATURE = 0.1;

function dbError(op: string, message: string): Error {
  return new Error(`Database ${op} failed: ${message}`);
}

export function createRuleDeps(): RuleDeps {
  const db = createAdminClient();
  return {
    async claimExtraction(id, staleBeforeIso) {
      const { data, error } = await db
        .from("raw_inputs")
        .update({ rules_status: "extracting", rules_started_at: new Date().toISOString(), rules_error: null })
        .eq("id", id)
        .eq("status", "indexed")
        .or(`rules_status.neq.extracting,rules_started_at.is.null,rules_started_at.lt."${staleBeforeIso}"`)
        .select("id");
      if (error) throw dbError("claim", error.message);
      return (data?.length ?? 0) > 0;
    },

    async getSourceState(id) {
      const { data, error } = await db.from("raw_inputs").select("status, rules_status, rules_started_at").eq("id", id).maybeSingle();
      if (error) throw dbError("read", error.message);
      return data;
    },

    async getChunks(id) {
      const { data, error } = await db.from("document_chunks").select("content").eq("raw_input_id", id).order("chunk_index");
      if (error) throw dbError("read", error.message);
      return (data ?? []).map((r) => r.content as string);
    },

    async generate(prompt) {
      const llm = await getSettings("llm");
      const call = (provider: "gemini" | "groq", model: string) => async () =>
        generateJson(prompt, { provider, model, apiKey: await getSecret(provider, "api_key"), temperature: EXTRACTION_TEMPERATURE });
      const fb = llm.fallback_provider;
      return withFallback(call(llm.provider, llm.model), fb !== "none" && llm.fallback_model ? call(fb, llm.fallback_model) : null);
    },

    async replacePendingRules(id, rules) {
      const { data, error } = await db.rpc("replace_pending_rules", { p_raw_input_id: id, p_rules: rules });
      if (error) throw dbError("rule write", error.message);
      return Number(data);
    },

    async updateSource(id, patch) {
      const { error } = await db.from("raw_inputs").update(patch).eq("id", id);
      if (error) throw dbError("update", error.message);
    },
  };
}

// ---------------------------------------------------------------------------- review queue

const RULE_COLS = "id, title, rule_text, category, priority, status, evidence, raw_input_id, created_at, reviewed_at, raw_inputs(title)";
const DUPLICATE = "This rule already exists — check the Approved and Rejected tabs";

type RuleRow = Omit<Rule, "priority" | "source_title"> & { priority: number; raw_inputs: { title: string | null } | null };

const toRule = ({ raw_inputs, priority, ...r }: RuleRow): Rule => ({
  ...r,
  priority: priority === PRIORITY.high ? "high" : "normal",
  source_title: raw_inputs?.title ?? null,
});

export async function listRules(status: RuleStatus): Promise<{ rules: Rule[]; counts: Record<RuleStatus, number> }> {
  const db = createAdminClient();
  const count = (s: RuleStatus) => db.from("knowledge_rules").select("id", { count: "exact", head: true }).eq("status", s);
  const [list, p, a, r] = await Promise.all([
    db.from("knowledge_rules").select(RULE_COLS).eq("status", status).order("priority", { ascending: false }).order("created_at", { ascending: false }).limit(200),
    count("pending"),
    count("approved"),
    count("rejected"),
  ]);
  const err = list.error ?? p.error ?? a.error ?? r.error;
  if (err) throw dbError("list", err.message);
  return {
    rules: (list.data as unknown as RuleRow[]).map(toRule),
    counts: { pending: p.count ?? 0, approved: a.count ?? 0, rejected: r.count ?? 0 },
  };
}

export async function addManualRule(input: z.infer<typeof manualRuleSchema>, userId: string): Promise<string> {
  const now = new Date().toISOString();
  const { data, error } = await createAdminClient()
    .from("knowledge_rules")
    .insert({
      title: input.title,
      rule_text: input.rule_text,
      category: input.category,
      priority: PRIORITY[input.priority],
      rule_hash: ruleHash(input.rule_text),
      status: "approved",
      created_by: userId,
      reviewed_by: userId,
      reviewed_at: now,
    })
    .select("id")
    .single();
  if (error) {
    if (error.code === "23505") throw new UserError(DUPLICATE);
    throw dbError("insert", error.message);
  }
  return data.id as string;
}

export async function reviewRule(id: string, input: z.infer<typeof reviewSchema>, userId: string): Promise<void> {
  const reviewed = { reviewed_by: userId, reviewed_at: new Date().toISOString() };
  const patch =
    input.action === "edit_approve"
      ? {
          ...reviewed,
          status: "approved",
          title: input.title,
          rule_text: input.rule_text,
          category: input.category,
          priority: PRIORITY[input.priority],
          rule_hash: ruleHash(input.rule_text),
        }
      : { ...reviewed, status: input.action === "approve" ? "approved" : "rejected" };
  const { data, error } = await createAdminClient().from("knowledge_rules").update(patch).eq("id", id).select("id");
  if (error) {
    if (error.code === "23505") throw new UserError(DUPLICATE);
    throw dbError("update", error.message);
  }
  if (!data?.length) throw new UserError("Rule not found — it may have been deleted");
}

export async function deleteRule(id: string): Promise<void> {
  const { data, error } = await createAdminClient().from("knowledge_rules").delete().eq("id", id).select("id");
  if (error) throw dbError("delete", error.message);
  if (!data?.length) throw new UserError("Rule not found — it may already be deleted");
}
