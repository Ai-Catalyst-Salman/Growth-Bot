import "server-only";
import { getSecret, getSettings, resolveLlmTarget } from "@/lib/config";
import { generateWithFallback } from "../llm/core.ts";
import { createAdminClient } from "@/lib/supabase/admin";
import { DuplicateError, type DuplicateRow, type KnowledgeDeps, type SourceRow } from "./pipeline.ts";
import { scrubSecrets } from "../secrets.ts";
import { embedBatch, transcribeVerbatim } from "./providers.ts";
import type { KnowledgeSource } from "./schema.ts";

/**
 * Real KnowledgeDeps: Supabase (service role — callers must have checked
 * admin first), the private raw-sources bucket, and the configured providers.
 */

const BUCKET = "raw-sources";

const SOURCE_COLS =
  "id, source_type, source_tag, title, status, content_text, content_hash, file_hash, storage_path, mime_type, original_filename, metadata, processing_started_at, updated_at";

const LIST_COLS =
  "id, source_type, source_tag, title, status, error, chunk_count, size_bytes, mime_type, metadata, original_filename, created_at, updated_at, processing_started_at, indexed_at, rules_status, rules_error, rules_started_at, rules_extracted_at";

function dbError(op: string, message: string): Error {
  return new Error(`Database ${op} failed: ${message}`);
}

export function createKnowledgeDeps(): KnowledgeDeps {
  const db = createAdminClient();

  return {
    async findByHash(col, hash) {
      const { data, error } = await db
        .from("raw_inputs")
        .select("id, title, status, processing_started_at, updated_at")
        .eq(col, hash)
        .maybeSingle();
      if (error) throw dbError("lookup", error.message);
      return data as DuplicateRow | null;
    },

    async insertSource(row) {
      const { data, error } = await db.from("raw_inputs").insert(row).select("id").single();
      if (error) {
        if (error.code === "23505") throw new DuplicateError();
        throw dbError("insert", error.message);
      }
      return data.id as string;
    },

    async updateSource(id, patch) {
      const { error } = await db.from("raw_inputs").update(patch).eq("id", id);
      if (error) throw dbError("update", error.message);
    },

    async getSource(id) {
      const { data, error } = await db.from("raw_inputs").select(SOURCE_COLS).eq("id", id).maybeSingle();
      if (error) throw dbError("read", error.message);
      return data as SourceRow | null;
    },

    async uploadObject(path, bytes, mime) {
      const { error } = await db.storage.from(BUCKET).upload(path, bytes, { contentType: mime, upsert: false });
      if (error) throw new Error(`Storage upload failed: ${error.message}`);
    },

    async downloadObject(path) {
      const { data, error } = await db.storage.from(BUCKET).download(path);
      if (error || !data) throw new Error(`Storage download failed: ${error?.message ?? "no data"}`);
      return new Uint8Array(await data.arrayBuffer());
    },

    async removeObject(path) {
      const { error } = await db.storage.from(BUCKET).remove([path]);
      if (error) throw new Error(`Storage remove failed: ${error.message}`);
    },

    async deleteSourceRow(id) {
      const { data, error } = await db.from("raw_inputs").delete().eq("id", id).select("id");
      if (error) throw dbError("delete", error.message);
      return (data?.length ?? 0) > 0;
    },

    async replaceChunks(id, model, chunks) {
      const { data, error } = await db.rpc("replace_document_chunks", {
        p_raw_input_id: id,
        p_model: model,
        p_chunks: chunks.map((c) => ({ ...c, embedding: `[${c.embedding.join(",")}]` })),
      });
      if (error) throw dbError("chunk write", error.message);
      return Number(data);
    },

    async embed(texts, title) {
      const { model } = await getSettings("embedding");
      const apiKey = await getSecret("gemini", "api_key");
      const vectors = await embedBatch(texts, { apiKey, model, title });
      return { vectors, model };
    },

    async transcribe(bytes, filename, mime) {
      // A missing/disabled integration just means that tier is skipped.
      const optionalKey = (slug: "gemini" | "groq") => getSecret(slug, "api_key").catch(() => null);
      const [geminiKey, groqKey] = await Promise.all([optionalKey("gemini"), optionalKey("groq")]);
      return transcribeVerbatim(bytes, {
        filename,
        mime,
        geminiKey,
        groqKey,
        onFallback: (err, failed, next) =>
          console.warn(
            `[knowledge] Transcription with ${failed} failed — trying ${next}. Reason:`,
            scrubSecrets(err instanceof Error ? `${err.name}: ${err.message}` : String(err)).slice(0, 300),
          ),
      });
    },

    async generateText(prompt) {
      const llm = await getSettings("llm");
      const { text } = await generateWithFallback(prompt, llm, { resolve: resolveLlmTarget, temperature: 0, timeoutMs: 60_000, attempts: 2 });
      return text;
    },

    async list() {
      const { data, error } = await db.from("raw_inputs").select(LIST_COLS).order("created_at", { ascending: false }).limit(200);
      if (error) throw dbError("list", error.message);
      return (data ?? []).map((r) => {
        const meta = (r.metadata ?? {}) as Record<string, unknown>;
        const source: KnowledgeSource = {
          id: r.id,
          source_type: r.source_type,
          source_tag: r.source_tag,
          title: r.title ?? "Untitled",
          status: r.status,
          error: r.error,
          chunk_count: r.chunk_count ?? 0,
          size_bytes: r.size_bytes === null ? null : Number(r.size_bytes),
          mime_type: r.mime_type,
          preview: null, // loaded on demand (GET /api/admin/knowledge/sources/[id])
          metadata: {
            duration_s: typeof meta.duration_s === "number" ? meta.duration_s : undefined,
            language: typeof meta.language === "string" ? meta.language : undefined,
            original_filename: r.original_filename ?? undefined,
          },
          created_at: r.created_at,
          updated_at: r.updated_at,
          processing_started_at: r.processing_started_at,
          indexed_at: r.indexed_at,
          rules_status: r.rules_status,
          rules_error: r.rules_error,
          rules_started_at: r.rules_started_at,
          rules_extracted_at: r.rules_extracted_at,
        };
        return source;
      });
    },
  };
}
