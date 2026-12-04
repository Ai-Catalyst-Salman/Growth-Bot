import "server-only";
import { getSecret, getSettings } from "@/lib/config";
import { createAdminClient } from "@/lib/supabase/admin";
import { embedBatch, generateJson } from "../knowledge/providers.ts";
import { getActivePersona } from "../persona/deps.ts";
import { withFallback } from "../rules/core.ts";
import { listActiveUpdates } from "../updates/deps.ts";
import type { Generated, RagDeps } from "./core.ts";
import type { Chunk } from "./schema.ts";

/** Real wiring (service role — callers must have checked admin first). */

const EMBED_TIMEOUT_MS = 10_000;
const GENERATE_TIMEOUT_MS = 20_000;
const ATTEMPTS = 2; // one retry per call; the whole answer has its own deadline

function fail(op: string, message: string): never {
  throw new Error(`Database ${op} failed: ${message}`);
}

export function createRagDeps(): RagDeps {
  const db = createAdminClient();
  return {
    async embedQuery(question) {
      const { model } = await getSettings("embedding");
      const apiKey = await getSecret("gemini", "api_key");
      const [v] = await embedBatch([question], { apiKey, model, taskType: "RETRIEVAL_QUERY", timeoutMs: EMBED_TIMEOUT_MS, attempts: ATTEMPTS });
      return v;
    },

    async matchChunks(vector, topK, minSimilarity) {
      const { data, error } = await db.rpc("match_document_chunks", {
        query_embedding: `[${vector.join(",")}]`,
        match_count: topK,
        min_similarity: minSimilarity,
      });
      if (error) fail("search", error.message);
      const rows = (data ?? []) as Omit<Chunk, "source_title">[];
      if (!rows.length) return [];
      const ids = [...new Set(rows.map((r) => r.raw_input_id))];
      const titles = await db.from("raw_inputs").select("id, title").in("id", ids);
      if (titles.error) fail("read", titles.error.message);
      const byId = new Map((titles.data ?? []).map((t) => [t.id as string, (t.title as string | null) ?? null]));
      return rows.map((r) => ({ ...r, source_title: byId.get(r.raw_input_id) ?? null }));
    },

    getPersona: getActivePersona,
    getActiveUpdates: listActiveUpdates,

    async getApprovedRules(limit) {
      const { data, error } = await db
        .from("knowledge_rules")
        .select("id, title, rule_text, priority")
        .eq("status", "approved")
        .eq("is_active", true)
        .order("priority", { ascending: false })
        .order("created_at", { ascending: false })
        .limit(limit);
      if (error) fail("read", error.message);
      return data ?? [];
    },

    async generate(prompt) {
      const llm = await getSettings("llm");
      const call = (provider: "gemini" | "groq", model: string, usedFallback: boolean) => async (): Promise<Generated> => ({
        text: await generateJson(prompt, {
          provider,
          model,
          apiKey: await getSecret(provider, "api_key"),
          temperature: llm.temperature,
          maxTokens: llm.max_output_tokens,
          timeoutMs: GENERATE_TIMEOUT_MS,
          attempts: ATTEMPTS,
        }),
        model,
        usedFallback,
      });
      const fb = llm.fallback_provider;
      return withFallback(call(llm.provider, llm.model, false), fb !== "none" && llm.fallback_model ? call(fb, llm.fallback_model, true) : null);
    },
  };
}
