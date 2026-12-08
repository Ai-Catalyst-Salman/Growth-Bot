import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

const { createSource, processSource, deleteSource, getSourcePreview, friendlyError, transcribeForReview, UserError, DuplicateError } = await import(
  "../src/lib/knowledge/pipeline.ts"
);
const { HttpError } = await import("../src/lib/knowledge/retry.ts");
import type { KnowledgeDeps } from "../src/lib/knowledge/pipeline.ts";

type Row = Record<string, unknown> & { id: string };
type Chunk = { raw_input_id: string; chunk_index: number; content: string; embedding: number[]; metadata: Record<string, unknown> };

/** In-memory KnowledgeDeps. Override any method per test. */
function fakeDeps(over: Record<string, unknown> = {}) {
  const rows = new Map<string, Row>();
  const objects = new Map<string, Uint8Array>();
  let chunks: Chunk[] = [];
  const calls = { embed: 0, transcribe: 0, replaceChunks: 0 };

  const deps = {
    async findByHash(col: "content_hash" | "file_hash", hash: string) {
      for (const r of rows.values())
        if (r[col] === hash)
          return {
            id: r.id,
            title: r.title as string,
            status: r.status as string,
            processing_started_at: (r.processing_started_at as string) ?? null,
            updated_at: r.updated_at as string,
          };
      return null;
    },
    async insertSource(row: Record<string, unknown>) {
      for (const r of rows.values()) {
        if ((row.content_hash && r.content_hash === row.content_hash) || (row.file_hash && r.file_hash === row.file_hash)) {
          throw new DuplicateError("duplicate");
        }
      }
      const id = randomUUID();
      rows.set(id, { ...row, id, storage_path: null, chunk_count: 0, error: null, updated_at: new Date().toISOString() });
      return id;
    },
    async updateSource(id: string, patch: Record<string, unknown>) {
      const r = rows.get(id);
      if (r) rows.set(id, { ...r, ...patch });
    },
    async getSource(id: string) {
      return (rows.get(id) as never) ?? null;
    },
    async uploadObject(path: string, bytes: Uint8Array) {
      objects.set(path, bytes);
    },
    async downloadObject(path: string) {
      const b = objects.get(path);
      if (!b) throw new Error("object not found");
      return b;
    },
    async removeObject(path: string) {
      objects.delete(path);
    },
    async deleteSourceRow(id: string) {
      chunks = chunks.filter((c) => c.raw_input_id !== id);
      return rows.delete(id);
    },
    async replaceChunks(id: string, model: string, cs: { chunk_index: number; content: string; embedding: number[]; metadata: Record<string, unknown> }[]) {
      calls.replaceChunks++;
      if (!rows.has(id)) throw new Error("raw input not found");
      chunks = chunks.filter((c) => c.raw_input_id !== id).concat(cs.map((c) => ({ ...c, raw_input_id: id })));
      rows.set(id, { ...rows.get(id)!, status: "indexed", chunk_count: cs.length, embedding_model: model, error: null });
      return cs.length;
    },
    async embed(texts: string[]) {
      calls.embed++;
      return { vectors: texts.map(() => Array(768).fill(0.1)), model: "gemini-embedding-001" };
    },
    async transcribe() {
      calls.transcribe++;
      return { text: "Venue booking Friday tak confirm karni hai. Advance 30 percent.", durationS: 8.5, language: "hindi", model: "gemini-3.8-flash" };
    },
    async list() {
      return [];
    },
    ...over,
  };
  return { deps: deps as unknown as KnowledgeDeps, rows, objects, calls, chunks: () => chunks };
}

const USER = randomUUID();
const longText = Array.from({ length: 30 }, (_, i) => `Rule ${i}: guests must confirm the venue by Friday evening.`).join(" ");
const wav = Uint8Array.from([...new TextEncoder().encode("RIFF"), 0, 0, 0, 0, ...new TextEncoder().encode("WAVE"), 1, 2, 3]);

test("manual paste → indexed with chunk_count and metadata on every chunk", async () => {
  const f = fakeDeps();
  const { id, reused } = await createSource(f.deps, { kind: "manual", title: "Venue SOP", sourceTag: "sop", text: longText }, USER);
  assert.equal(reused, false);
  assert.equal(f.rows.get(id)!.status, "pending");
  await processSource(f.deps, id);
  const row = f.rows.get(id)!;
  assert.equal(row.status, "indexed");
  assert.ok((row.chunk_count as number) >= 2);
  assert.equal(f.chunks().length, row.chunk_count);
  f.chunks().forEach((c, i) => {
    assert.equal(c.chunk_index, i);
    assert.deepEqual(c.metadata, { source_type: "manual", source_tag: "sop", title: "Venue SOP", chunk_index: i });
    assert.equal(c.embedding.length, 768);
  });
});

test("dedupes identical normalised text", async () => {
  const f = fakeDeps();
  const a = await createSource(f.deps, { kind: "manual", title: "A", sourceTag: "sop", text: "a  b" }, USER);
  await processSource(f.deps, a.id);
  await assert.rejects(
    createSource(f.deps, { kind: "manual", title: "B", sourceTag: "slack", text: "a b\n" }, USER),
    (e: Error) => e instanceof UserError && /Already in your knowledge base as “A”/.test(e.message),
  );
  assert.equal(f.rows.size, 1);
});

test("retries a failed duplicate instead of rejecting", async () => {
  const f = fakeDeps();
  const a = await createSource(f.deps, { kind: "manual", title: "A", sourceTag: "sop", text: "same text" }, USER);
  await f.deps.updateSource(a.id, { status: "failed", error: "x" });
  const b = await createSource(f.deps, { kind: "manual", title: "A again", sourceTag: "sop", text: "same text" }, USER);
  assert.deepEqual(b, { id: a.id, reused: true });
});

test("reuses a duplicate stuck in pending instead of blocking the re-upload", async () => {
  const f = fakeDeps();
  const a = await createSource(f.deps, { kind: "manual", title: "A", sourceTag: "sop", text: "stuck text" }, USER);
  await f.deps.updateSource(a.id, { updated_at: new Date(Date.now() - 11 * 60 * 1000).toISOString() });
  const b = await createSource(f.deps, { kind: "manual", title: "A", sourceTag: "sop", text: "stuck text" }, USER);
  assert.deepEqual(b, { id: a.id, reused: true });
});

test("a fresh pending duplicate is still rejected", async () => {
  const f = fakeDeps();
  await createSource(f.deps, { kind: "manual", title: "A", sourceTag: "sop", text: "queued text" }, USER);
  await assert.rejects(createSource(f.deps, { kind: "manual", title: "B", sourceTag: "sop", text: "queued text" }, USER), /Already in your knowledge base/);
});

test("text files over 200,000 characters are rejected like pasted text", async () => {
  const f = fakeDeps();
  const big = "word ".repeat(40_001); // 200,005 chars after normalisation
  await assert.rejects(
    createSource(f.deps, { kind: "text_file", sourceTag: "whatsapp", filename: "chat.txt", text: big, bytes: new TextEncoder().encode(big) }, USER),
    (e: Error) => e instanceof UserError && /200,000 characters/.test(e.message),
  );
  assert.equal(f.rows.size, 0);
});

test("empty text after cleaning → UserError, nothing inserted", async () => {
  const f = fakeDeps();
  await assert.rejects(createSource(f.deps, { kind: "manual", title: "A", sourceTag: "sop", text: " \u0007\n\n " }, USER), UserError);
  assert.equal(f.rows.size, 0);
});

test("text file: stored under a uuid path, title defaults to filename stem", async () => {
  const f = fakeDeps();
  const bytes = new TextEncoder().encode(longText);
  const { id } = await createSource(
    f.deps,
    { kind: "text_file", sourceTag: "whatsapp", filename: "Group chat.txt", text: longText, bytes },
    USER,
  );
  const row = f.rows.get(id)!;
  assert.equal(row.title, "Group chat");
  assert.equal(row.original_filename, "Group chat.txt");
  assert.match(row.storage_path as string, new RegExp(`^text_file/\\d{4}/\\d{2}/${id}\\.txt$`));
  assert.ok(f.objects.has(row.storage_path as string));
  await processSource(f.deps, id);
  assert.equal(f.rows.get(id)!.status, "indexed");
});

test("voice note: transcribes, stores transcript + duration, then indexes", async () => {
  const f = fakeDeps();
  const { id } = await createSource(
    f.deps,
    { kind: "voice_note", sourceTag: "meeting", filename: "note.wav", ext: "wav", mime: "audio/wav", bytes: wav },
    USER,
  );
  assert.equal(f.rows.get(id)!.content_text ?? null, null);
  await processSource(f.deps, id);
  const row = f.rows.get(id)!;
  assert.equal(row.status, "indexed");
  assert.match(row.content_text as string, /Venue booking/);
  assert.ok(row.content_hash);
  assert.deepEqual(row.metadata, { duration_s: 8.5, language: "hindi", transcription_model: "gemini-3.8-flash" });
  assert.equal(f.calls.transcribe, 1);
});

test("same audio file twice is rejected before transcription", async () => {
  const f = fakeDeps();
  const input = { kind: "voice_note", sourceTag: "meeting", filename: "a.wav", ext: "wav", mime: "audio/wav", bytes: wav } as const;
  const a = await createSource(f.deps, input, USER);
  await processSource(f.deps, a.id);
  await assert.rejects(createSource(f.deps, { ...input, filename: "b.wav" }, USER), /Already in your knowledge base/);
  assert.equal(f.calls.transcribe, 1);
});

test("voice transcript identical to existing text → failed, not embedded twice", async () => {
  const f = fakeDeps();
  const t = await createSource(
    f.deps,
    { kind: "manual", title: "Typed notes", sourceTag: "sop", text: "Venue booking Friday tak confirm karni hai. Advance 30 percent." },
    USER,
  );
  await processSource(f.deps, t.id);
  const v = await createSource(f.deps, { kind: "voice_note", sourceTag: "meeting", filename: "n.wav", ext: "wav", mime: "audio/wav", bytes: wav }, USER);
  await processSource(f.deps, v.id);
  const row = f.rows.get(v.id)!;
  assert.equal(row.status, "failed");
  assert.match(row.error as string, /Same content as “Typed notes”/);
  assert.equal(f.calls.replaceChunks, 1);
  // retry must not embed it either
  await processSource(f.deps, v.id);
  assert.equal(f.rows.get(v.id)!.status, "failed");
  assert.equal(f.calls.replaceChunks, 1);
  assert.equal(f.calls.transcribe, 1, "transcript is reused on retry");
});

test("marks failed with a friendly message when the provider is disabled", async () => {
  const f = fakeDeps({
    async embed() {
      throw new Error('Integration "gemini" is disabled in Admin → Settings');
    },
  });
  const { id } = await createSource(f.deps, { kind: "manual", title: "A", sourceTag: "sop", text: longText }, USER);
  await processSource(f.deps, id);
  const row = f.rows.get(id)!;
  assert.equal(row.status, "failed");
  assert.match(row.error as string, /Turn on Google Gemini in Settings & Integrations/);
  assert.equal(f.calls.replaceChunks, 0);
});

test("embedding failure leaves existing chunks untouched", async () => {
  let fail = false;
  const f = fakeDeps();
  const base = f.deps as unknown as { embed: (t: string[]) => Promise<unknown> };
  const realEmbed = base.embed;
  base.embed = async (t: string[]) => {
    if (fail) throw new HttpError(503, "Gemini embedding failed (HTTP 503)");
    return realEmbed(t);
  };
  const { id } = await createSource(f.deps, { kind: "manual", title: "A", sourceTag: "sop", text: longText }, USER);
  await processSource(f.deps, id);
  const before = f.chunks().length;
  assert.ok(before >= 2);
  fail = true;
  await processSource(f.deps, id);
  assert.equal(f.chunks().length, before);
  assert.equal(f.rows.get(id)!.status, "failed");
});

test("reprocess replaces chunks atomically", async () => {
  const f = fakeDeps();
  const { id } = await createSource(f.deps, { kind: "manual", title: "A", sourceTag: "sop", text: longText }, USER);
  await processSource(f.deps, id);
  const n = f.chunks().length;
  await processSource(f.deps, id);
  assert.equal(f.calls.replaceChunks, 2);
  assert.equal(f.chunks().length, n);
  assert.deepEqual(
    f.chunks().map((c) => c.chunk_index),
    Array.from({ length: n }, (_, i) => i),
  );
});

test("processSource never throws, even if the status update fails", async () => {
  const f = fakeDeps({
    async getSource() {
      throw new Error("db down");
    },
    async updateSource() {
      throw new Error("db down");
    },
  });
  await processSource(f.deps, randomUUID());
});

test("upload failure removes the inserted row", async () => {
  const f = fakeDeps({
    async uploadObject() {
      throw new Error("storage 500");
    },
  });
  await assert.rejects(
    createSource(f.deps, { kind: "text_file", sourceTag: "sop", filename: "a.txt", text: "hello", bytes: new TextEncoder().encode("hello") }, USER),
    (e: Error) => e instanceof UserError && /Could not store the file/.test(e.message),
  );
  assert.equal(f.rows.size, 0);
});

test("insert race on the unique hash index is reported as a duplicate", async () => {
  const f = fakeDeps();
  await createSource(f.deps, { kind: "manual", title: "First", sourceTag: "sop", text: "race" }, USER);
  // The second create's lookup misses (race), but the insert hits the unique hash index.
  let lookups = 0;
  const deps = {
    ...(f.deps as object),
    findByHash: async (col: "content_hash" | "file_hash", hash: string) =>
      lookups++ === 0 ? null : (f.deps as { findByHash: (c: string, h: string) => Promise<unknown> }).findByHash(col, hash),
  } as never;
  await assert.rejects(
    createSource(deps, { kind: "manual", title: "Second", sourceTag: "sop", text: "race" }, USER),
    (e: Error) => e instanceof UserError && /Already in your knowledge base as “First”/.test(e.message),
  );
  assert.equal(f.rows.size, 1);
});

test("delete removes row, chunks and storage object; storage failure → storageWarning true", async () => {
  const f = fakeDeps();
  const bytes = new TextEncoder().encode(longText);
  const { id } = await createSource(f.deps, { kind: "text_file", sourceTag: "sop", filename: "a.txt", text: longText, bytes }, USER);
  await processSource(f.deps, id);
  const path = f.rows.get(id)!.storage_path as string;
  assert.deepEqual(await deleteSource(f.deps, id), { storageWarning: false });
  assert.equal(f.rows.size, 0);
  assert.equal(f.chunks().length, 0);
  assert.equal(f.objects.has(path), false);

  const g = fakeDeps({
    async removeObject() {
      throw new Error("storage down");
    },
  });
  const s = await createSource(g.deps, { kind: "text_file", sourceTag: "sop", filename: "b.txt", text: "hi", bytes: new TextEncoder().encode("hi") }, USER);
  assert.deepEqual(await deleteSource(g.deps, s.id), { storageWarning: true });
  assert.equal(g.rows.size, 0);
});

test("delete of an unknown id → UserError", async () => {
  await assert.rejects(deleteSource(fakeDeps().deps, randomUUID()), UserError);
});

test("getSourcePreview returns the first 400 chars", async () => {
  const f = fakeDeps();
  const { id } = await createSource(f.deps, { kind: "manual", title: "A", sourceTag: "sop", text: longText }, USER);
  const p = await getSourcePreview(f.deps, id);
  assert.equal(p, longText.slice(0, 400));
});

test("transcribeForReview: returns the transcript, stores nothing (no row, no audio object)", async () => {
  const seen: { name: string; mime: string }[] = [];
  const f = fakeDeps({
    async transcribe(_b: Uint8Array, name: string, mime: string) {
      seen.push({ name, mime });
      return { text: "  Sharma  wedding\r\n\r\n\r\nvenue Friday  ", durationS: 4, language: "hindi", model: "m" };
    },
  });
  const t = await transcribeForReview(f.deps, "../Client call.wav", wav);
  assert.deepEqual(t, { text: "Sharma wedding\n\nvenue Friday", durationS: 4, language: "hindi", model: "m", romanized: false });
  assert.deepEqual(seen, [{ name: "audio.wav", mime: "audio/wav" }]);
  assert.equal(f.rows.size, 0);
  assert.equal(f.objects.size, 0);
});

test("transcribeForReview: invalid audio is rejected before calling the provider", async () => {
  const f = fakeDeps();
  await assert.rejects(transcribeForReview(f.deps, "notes.txt", wav), (e: Error) => e instanceof UserError && /Voice notes must be/.test(e.message));
  await assert.rejects(transcribeForReview(f.deps, "fake.mp3", new TextEncoder().encode("hello")), /don't match a \.mp3/);
  await assert.rejects(transcribeForReview(f.deps, "empty.wav", new Uint8Array()), /empty/);
  assert.equal(f.calls.transcribe, 0);
});

test("transcribeForReview: silence and provider errors give safe messages (no secrets)", async () => {
  const silent = fakeDeps({ transcribe: async () => ({ text: " \n ", durationS: 1, language: null }) });
  await assert.rejects(transcribeForReview(silent.deps, "a.wav", wav), /No speech detected/);

  const badKey = fakeDeps({
    async transcribe() {
      throw new HttpError(401, "Groq transcription failed (HTTP 401)");
    },
  });
  await assert.rejects(transcribeForReview(badKey.deps, "a.wav", wav), (e: Error) => e instanceof UserError && /Groq rejected the API key/.test(e.message));

  const leaky = fakeDeps({
    async transcribe() {
      throw new Error("fetch failed: Authorization Bearer gsk_SECRETSECRETSECRET");
    },
  });
  const origError = console.error;
  const logged: string[] = [];
  console.error = (...a: unknown[]) => void logged.push(a.join(" "));
  try {
    await assert.rejects(transcribeForReview(leaky.deps, "a.wav", wav), (e: Error) => {
      assert.ok(e instanceof UserError);
      assert.equal(e.message, "Transcription failed — retry, or check the server log");
      return true;
    });
  } finally {
    console.error = origError;
  }
  assert.ok(logged.length > 0);
  assert.ok(logged.every((l) => !l.includes("gsk_SECRETSECRETSECRET")), "secret must be redacted from logs");
});

test("edited transcript saved as .txt → text_file source, indexed, no audio kept", async () => {
  const f = fakeDeps();
  const { text } = await transcribeForReview(f.deps, "call.wav", wav);
  const edited = text.replace("Venue booking", "Venue booking (Leela Palace)");
  const bytes = new TextEncoder().encode(edited);
  const { id } = await createSource(f.deps, { kind: "text_file", title: "Client call", sourceTag: "sop", filename: "Client call.txt", text: edited, bytes }, USER);
  await processSource(f.deps, id);
  const row = f.rows.get(id)!;
  assert.equal(row.source_type, "text_file");
  assert.equal(row.status, "indexed");
  assert.equal(row.content_text, edited);
  assert.equal(row.size_bytes, bytes.length);
  assert.equal(row.mime_type, "text/plain");
  assert.match(row.storage_path as string, /^text_file\/.*\.txt$/);
  assert.deepEqual([...f.objects.keys()], [row.storage_path]);
  assert.ok(f.chunks().every((c) => c.metadata.source_type === "text_file" && c.embedding.length === 768));
  assert.equal(f.calls.transcribe, 1, "indexing the saved text never re-transcribes");
});

test("friendlyError never leaks raw provider text", () => {
  assert.equal(friendlyError(new Error("HTTP 400: key=AIzaSECRET")), "Processing failed — retry, or check the server log");
  assert.match(friendlyError(new Error('Integration "groq" has no "api_key" configured')), /Turn on Groq/);
  assert.match(friendlyError(new HttpError(429, "Gemini embedding failed (HTTP 429)")), /Rate limited by Gemini/);
  assert.match(friendlyError(new HttpError(401, "Groq transcription failed (HTTP 401)")), /Groq rejected the API key/);
  assert.equal(friendlyError(new UserError("Nice message")), "Nice message");
  const timeout = new Error("t");
  timeout.name = "TimeoutError";
  assert.match(friendlyError(timeout), /timed out/);
});
