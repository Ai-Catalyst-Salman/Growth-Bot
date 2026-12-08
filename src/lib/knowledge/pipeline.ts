import "server-only";
import { scrubSecrets } from "../secrets.ts";
import { sanitizeFilename, sha256Hex, storagePathFor, validateAudioFile } from "./files.ts";
import type { Transcript } from "./providers.ts";
import { hasIndicScript, romanizeTranscript } from "./romanize.ts";
import { HttpError } from "./retry.ts";
import { LIMITS, STALE_PROCESSING_MS, type KnowledgeSource, type KnowledgeStatus, type SourceTag, type SourceType } from "./schema.ts";
import { chunkText, estimateTokens, normalizeText } from "./text.ts";

/**
 * Ingestion pipeline: create (validate + dedupe + store) → process (transcribe →
 * chunk → embed → atomic chunk swap). All I/O goes through KnowledgeDeps so the
 * logic is unit-tested with in-memory fakes; see deps.ts for the real wiring.
 *
 * Invariant: chunks are only ever written by replaceChunks() — one DB transaction
 * that also marks the source "indexed" — as the very last step. Any earlier
 * failure marks the source "failed" and leaves existing chunks untouched.
 */

/** A message that is safe to show the admin verbatim. */
export class UserError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UserError";
  }
}

/** Thrown by deps.insertSource when the unique hash index rejects the row. */
export class DuplicateError extends Error {
  constructor(message = "duplicate") {
    super(message);
    this.name = "DuplicateError";
  }
}

export type NewSourceRow = {
  source_type: SourceType;
  source_tag: SourceTag;
  title: string;
  status: "pending";
  original_filename: string | null;
  size_bytes: number | null;
  mime_type: string | null;
  content_text: string | null;
  content_hash: string | null;
  file_hash: string | null;
  metadata: Record<string, unknown>;
  created_by: string;
};

export type SourceRow = {
  id: string;
  source_type: SourceType;
  source_tag: SourceTag;
  title: string;
  status: KnowledgeStatus;
  content_text: string | null;
  content_hash: string | null;
  file_hash: string | null;
  storage_path: string | null;
  mime_type: string | null;
  original_filename: string | null;
  metadata: Record<string, unknown> | null;
  processing_started_at: string | null;
  updated_at: string;
};

export type DuplicateRow = Pick<SourceRow, "id" | "title" | "status" | "processing_started_at" | "updated_at">;

export type ChunkRow = {
  chunk_index: number;
  content: string;
  token_count: number;
  embedding: number[];
  metadata: Record<string, unknown>;
};

export type KnowledgeDeps = {
  findByHash(col: "content_hash" | "file_hash", hash: string): Promise<DuplicateRow | null>;
  insertSource(row: NewSourceRow): Promise<string>;
  updateSource(id: string, patch: Record<string, unknown>): Promise<void>;
  getSource(id: string): Promise<SourceRow | null>;
  uploadObject(path: string, bytes: Uint8Array, mime: string): Promise<void>;
  downloadObject(path: string): Promise<Uint8Array>;
  removeObject(path: string): Promise<void>;
  deleteSourceRow(id: string): Promise<boolean>;
  replaceChunks(id: string, model: string, chunks: ChunkRow[]): Promise<number>;
  embed(texts: string[], title: string): Promise<{ vectors: number[][]; model: string }>;
  /** Gemini verbatim → Groq Whisper fallback (see providers.transcribeVerbatim). */
  transcribe(bytes: Uint8Array, filename: string, mime: string): Promise<Transcript>;
  /** One JSON-mode call to the configured chat LLM (with its fallback). */
  generateText(prompt: { system: string; user: string }): Promise<string>;
  list(): Promise<KnowledgeSource[]>;
};

export type CreateInput =
  | { kind: "manual"; title: string; sourceTag: SourceTag; text: string }
  | { kind: "text_file"; title?: string; sourceTag: SourceTag; filename: string; text: string; bytes: Uint8Array }
  | { kind: "voice_note"; title?: string; sourceTag: SourceTag; filename: string; ext: string; mime: string; bytes: Uint8Array };

const PREVIEW_CHARS = 400;

function stem(filename: string): string {
  const i = filename.lastIndexOf(".");
  return (i > 0 ? filename.slice(0, i) : filename).trim() || "Untitled";
}

function duplicateMessage(title: string) {
  return `Already in your knowledge base as “${title}”`;
}

/** Existing row with the same hash: reuse it if it failed or is stuck, else reject as a duplicate. */
async function resolveDuplicate(deps: KnowledgeDeps, col: "content_hash" | "file_hash", hash: string) {
  const existing = await deps.findByHash(col, hash);
  if (!existing) return null;
  if (canReprocess(existing)) return { id: existing.id, reused: true };
  throw new UserError(duplicateMessage(existing.title));
}

export async function createSource(deps: KnowledgeDeps, input: CreateInput, userId: string): Promise<{ id: string; reused: boolean }> {
  let row: NewSourceRow;
  let hashCol: "content_hash" | "file_hash";
  let hash: string;

  if (input.kind === "voice_note") {
    hashCol = "file_hash";
    hash = sha256Hex(input.bytes);
    const filename = sanitizeFilename(input.filename);
    row = {
      source_type: "voice_note",
      source_tag: input.sourceTag,
      title: input.title?.trim() || stem(filename),
      status: "pending",
      original_filename: filename,
      size_bytes: input.bytes.length,
      mime_type: input.mime,
      content_text: null,
      content_hash: null,
      file_hash: hash,
      metadata: {},
      created_by: userId,
    };
  } else {
    const text = normalizeText(input.text);
    if (!text) throw new UserError("The text is empty after cleaning");
    if (text.length > LIMITS.textChars) {
      throw new UserError("This has more than 200,000 characters of text — split it into smaller files");
    }
    hashCol = "content_hash";
    hash = sha256Hex(text);
    const filename = input.kind === "text_file" ? sanitizeFilename(input.filename) : null;
    row = {
      source_type: input.kind,
      source_tag: input.sourceTag,
      title: input.title?.trim() || (filename ? stem(filename) : "Untitled"),
      status: "pending",
      original_filename: filename,
      size_bytes: input.kind === "text_file" ? input.bytes.length : new TextEncoder().encode(text).length,
      mime_type: input.kind === "text_file" ? "text/plain" : null,
      content_text: text,
      content_hash: hash,
      file_hash: null,
      metadata: {},
      created_by: userId,
    };
  }

  const dup = await resolveDuplicate(deps, hashCol, hash);
  if (dup) return dup;

  let id: string;
  try {
    id = await deps.insertSource(row);
  } catch (err) {
    if (!(err instanceof DuplicateError)) throw err;
    const raced = await resolveDuplicate(deps, hashCol, hash);
    if (raced) return raced;
    throw new UserError("This content was just added — refresh the list");
  }

  if (input.kind !== "manual") {
    const ext = input.kind === "voice_note" ? input.ext : "txt";
    const path = storagePathFor(input.kind, id, ext);
    try {
      await deps.uploadObject(path, input.bytes, row.mime_type ?? "application/octet-stream");
      await deps.updateSource(id, { storage_path: path });
    } catch (err) {
      console.error("[knowledge] upload failed", err instanceof Error ? err.message : err);
      await deps.deleteSourceRow(id).catch(() => {});
      throw new UserError("Could not store the file — please try again");
    }
  }

  return { id, reused: false };
}

/**
 * Voice note → transcript for the admin to review and edit. Stateless: the audio
 * lives only in memory for this call — nothing is written to the DB or storage.
 * The edited transcript is later saved as a normal .txt source.
 */
export async function transcribeForReview(
  deps: Pick<KnowledgeDeps, "transcribe" | "generateText">,
  filename: string,
  bytes: Uint8Array,
): Promise<Transcript & { romanized: boolean }> {
  const v = validateAudioFile(filename, bytes);
  if (!v.ok) throw new UserError(v.error);
  let t: Awaited<ReturnType<KnowledgeDeps["transcribe"]>>;
  try {
    t = await deps.transcribe(bytes, `audio.${v.ext}`, v.mime);
  } catch (err) {
    if (!(err instanceof UserError)) {
      console.error("[knowledge] transcription failed", scrubSecrets(err instanceof Error ? `${err.name}: ${err.message}` : String(err)).slice(0, 500));
    }
    const msg = friendlyError(err);
    throw new UserError(msg.startsWith("Processing failed") ? "Transcription failed — retry, or check the server log" : msg);
  }
  let text = normalizeText(t.text);
  if (!text) throw new UserError("No speech detected in the audio");

  // Output must be Roman Hinglish: transliterate any Devanagari/Gujarati script (never translate).
  let romanized = false;
  if (hasIndicScript(text)) {
    const r = await romanizeTranscript(text, (p) => deps.generateText(p));
    if (r.failed) {
      const e = r.errors[0];
      console.warn(
        `[knowledge] Roman Hinglish conversion incomplete (${r.failed} piece(s) kept as-is):`,
        scrubSecrets(e instanceof Error ? `${e.name}: ${e.message}` : String(e)).slice(0, 300),
      );
    }
    text = normalizeText(r.text);
    romanized = r.converted > 0;
  }

  if (text.length > LIMITS.textChars) throw new UserError("The transcript is longer than 200,000 characters — split the audio into shorter notes");
  return { text, durationS: t.durationS, language: t.language, model: t.model, romanized };
}

export async function processSource(deps: KnowledgeDeps, id: string): Promise<void> {
  try {
    const row = await deps.getSource(id);
    if (!row) return;
    await deps.updateSource(id, { status: "processing", processing_started_at: new Date().toISOString(), error: null });

    let text = row.content_text;
    let metadata = row.metadata ?? {};

    if (row.source_type === "voice_note" && !text) {
      if (!row.storage_path) throw new UserError("The audio file is missing — delete this source and upload it again");
      const bytes = await deps.downloadObject(row.storage_path);
      const t = await deps.transcribe(bytes, row.original_filename ?? "audio", row.mime_type ?? "application/octet-stream");
      text = normalizeText(t.text);
      metadata = { ...metadata, duration_s: t.durationS, language: t.language, transcription_model: t.model };
      // Save the transcript right away so a later retry never re-transcribes.
      await deps.updateSource(id, { content_text: text, metadata });
    }

    if (!text) throw new UserError("Nothing to index — the text is empty");

    if (!row.content_hash) {
      const hash = sha256Hex(text);
      const dup = await deps.findByHash("content_hash", hash);
      if (dup && dup.id !== id) throw new UserError(`Same content as “${dup.title}” — not embedded twice`);
      await deps.updateSource(id, { content_hash: hash });
    }

    const chunks = chunkText(text);
    if (!chunks.length) throw new UserError("Nothing to index — the text is empty");

    const { vectors, model } = await deps.embed(
      chunks.map((c) => c.content),
      row.title,
    );
    if (vectors.length !== chunks.length) throw new Error("Embedding count mismatch");

    await deps.replaceChunks(
      id,
      model,
      chunks.map((c, i) => ({
        chunk_index: c.index,
        content: c.content,
        token_count: estimateTokens(c.content),
        embedding: vectors[i],
        metadata: { source_type: row.source_type, source_tag: row.source_tag, title: row.title, chunk_index: c.index },
      })),
    );
  } catch (err) {
    if (!(err instanceof UserError)) console.error("[knowledge] processing failed", id, err instanceof Error ? err.message : err);
    try {
      await deps.updateSource(id, { status: "failed", error: friendlyError(err) });
    } catch (e2) {
      console.error("[knowledge] could not record failure", id, e2 instanceof Error ? e2.message : e2);
    }
  }
}

/**
 * Failed sources may be re-run, and so may ones stuck past STALE_PROCESSING_MS:
 * "processing" (measured from processing_started_at) or "pending" (from updated_at,
 * e.g. the server stopped before the background job started).
 */
export function canReprocess(row: Pick<SourceRow, "status" | "processing_started_at" | "updated_at">, now = Date.now()): boolean {
  if (row.status === "failed") return true;
  const since = row.status === "processing" ? row.processing_started_at : row.status === "pending" ? row.updated_at : null;
  return !!since && now - Date.parse(since) > STALE_PROCESSING_MS;
}

export async function deleteSource(deps: KnowledgeDeps, id: string): Promise<{ storageWarning: boolean }> {
  const row = await deps.getSource(id);
  if (!row) throw new UserError("Source not found — it may already be deleted");
  await deps.deleteSourceRow(id); // chunks cascade
  if (!row.storage_path) return { storageWarning: false };
  try {
    await deps.removeObject(row.storage_path);
    return { storageWarning: false };
  } catch (err) {
    console.error("[knowledge] storage remove failed", row.storage_path, err instanceof Error ? err.message : err);
    return { storageWarning: true };
  }
}

export async function getSourcePreview(deps: KnowledgeDeps, id: string): Promise<string | null> {
  const row = await deps.getSource(id);
  if (!row) throw new UserError("Source not found");
  return row.content_text ? row.content_text.slice(0, PREVIEW_CHARS) : null;
}

/** Messages we construct ourselves (no provider text inside) — safe to show. */
const SAFE_MESSAGES = new Set([
  "No speech detected in the audio",
  "Voice notes over 14 MB need Groq — turn it on in Settings & Integrations",
  "Gemini transcript was cut off",
  "Gemini time budget used up",
  "Embedding service returned an unexpected shape",
  "The model returned an empty answer",
]);

export function friendlyError(err: unknown): string {
  const out = (() => {
    if (err instanceof UserError) return err.message;
    if (err instanceof HttpError) {
      const provider = /groq/i.test(err.message) ? "Groq" : "Gemini";
      if (err.status === 429) return `Rate limited by ${provider} — retry in a minute`;
      if (err.status === 401 || err.status === 403) return `${provider} rejected the API key — check it in Settings & Integrations`;
      return err.message; // our own fixed "… failed (HTTP n)" text
    }
    if (err instanceof Error) {
      const integration = err.message.match(/^Integration "(gemini|groq)" (is disabled|has no|not found)/);
      if (integration) {
        const name = integration[1] === "gemini" ? "Google Gemini" : "Groq";
        return `Turn on ${name} in Settings & Integrations, then retry`;
      }
      if (err.name === "TimeoutError") return "The provider timed out — retry";
      if (SAFE_MESSAGES.has(err.message)) return err.message;
    }
    return "Processing failed — retry, or check the server log";
  })();
  return out.slice(0, 300);
}
