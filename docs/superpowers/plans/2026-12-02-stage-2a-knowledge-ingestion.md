# Stage 2A — Knowledge Base Ingestion, Chunking & 768-dim Embeddings Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Admins can add knowledge to `/admin/knowledge` by pasting text, uploading a `.txt` file, or uploading a voice note. Each source is cleaned, chunked, embedded at 768 dims with Gemini and saved to `document_chunks`. Every source shows a clear status and can be retried or deleted safely. This stage also fixes the misleading "DISABLED" badge on `/admin/settings`.

**Architecture:** There are three thin route handlers under `/api/admin/knowledge/*`. Each one validates the request and creates a `raw_inputs` row (deduplicated by SHA-256). It then returns `202` and uses Next's `after()` to run a single pipeline: transcribe (voice only) → normalise → chunk → batch-embed → **one atomic Postgres RPC** that swaps in the chunks and marks the row `indexed`. All logic lives in small pure or dependency-injected modules under `src/lib/knowledge/`, unit-tested with `node --test`. The routes and UI are wiring only. Chunks are written in one transaction at the very end, so a failure at any step leaves the knowledge base exactly as it was. The row is marked `failed` with a safe message.

**Tech Stack:** Next.js 16.4 route handlers + `after()` · Supabase Postgres/pgvector + Storage (service-role client) · Gemini `batchEmbedContents` · Groq `audio/transcriptions` · zod 4 · `node --test` (`.test.mts`).

**Spec:** The user's Stage 2A request (this conversation, 2026-12-02). Its requirements are restated verbatim-in-substance under Global Constraints.

## Global Constraints

- Scope is **only** Stage 2A plus the settings badge fix. No rule extraction, persona, live updates or Slack webhooks.
- Embeddings: model from `getSettings("embedding").model` (seeded `gemini-embedding-001`), `outputDimensionality: 768`, `taskType: "RETRIEVAL_DOCUMENT"`. Vectors must be exactly 768 floats or the source fails.
- Transcription: Groq `whisper-large-v3-turbo`, key via `getSecret("groq", "api_key")`. Embedding key via `getSecret("gemini", "api_key")`. Both throw if the integration is disabled, so the UI must say so plainly.
- Chunker: ~800 chars target (`CHUNK_SIZE = 800`), ~150 chars overlap (`CHUNK_OVERLAP = 150`), paragraph → sentence → word boundaries, `chunk_index` from 0.
- Status values on `raw_inputs`: `pending` → `processing` → `indexed` | `failed`. (`processed` is renamed to `indexed`. The table is empty today, so this is verified safe.)
- Source tags (exact list): `whatsapp`, `slack`, `granola`, `sop`, `email`, `meeting`, `other`.
- Limits: pasted text ≤ 200,000 chars · `.txt` ≤ 2 MB (2,097,152 bytes) · audio ≤ 25 MB (26,214,400 bytes, matching the bucket limit and Groq's free-tier cap) · title ≤ 160 chars.
- Audio extensions (exact): `.mp3 .wav .m4a .webm .ogg`. Text extension: `.txt` only.
- The user-supplied filename is **never** part of a storage path. Paths are `{source_type}/{yyyy}/{mm}/{raw_input_id}.{ext}`.
- Every `/api/admin/knowledge/*` handler: same-origin check → `getAdmin()` (session + `public.admins`) → zod validation. Error bodies are `{ ok:false, error:string }` with fixed, user-safe messages: no stack traces, no provider response bodies, no secrets. Details go to `console.error` only after passing through `redact()`.
- Reuse existing conventions: `ActionResult` shape, `createAdminClient()` (server only, after auth), `cn`/`Card`/`Button`/`Chip`/`Notice` from `src/components/ui.tsx`, zod schemas in shared files, `import "server-only"` at the top of every server module.
- Next 16 specifics (checked in `node_modules/next/dist/docs`): with `cacheComponents` the route segment configs `dynamic`/`revalidate` are removed, so **do not export them**. Use `export const maxDuration = 300` only. `src/proxy.ts` buffers request bodies to **10 MB** by default, so `experimental.proxyClientMaxBodySize: "26mb"` is required or voice uploads get truncated.
- `supabase/schema.sql` stays the single idempotent source of truth. Stage 2A SQL is appended as its own section, and the user re-runs the file in the Supabase SQL Editor.

## Review Focus

1. **The same content uploaded twice** (same `.txt`, the same text pasted with different spacing, the same audio file) should return "Already in your knowledge base as ‹title›" and create no new chunks. If the earlier copy `failed`, it should be re-processed instead of rejected. → Tests in Task 6 (`dedupes identical normalised text`, `retries a failed duplicate instead of rejecting`).
2. **Gemini or Groq switched off, or the key missing** (true right now: both are `enabled:false` in the DB) should give the source a `failed` status with "Turn on Google Gemini in Settings & Integrations", not a 500 or a row stuck in `processing`. → Task 6 test `marks failed with a friendly message when the provider is disabled`.
3. **A file renamed to look valid** (a `.exe` renamed `notes.txt`, a PDF renamed `.mp3`, a UTF-16 or binary `.txt`) should be rejected before anything is uploaded. → Task 4 magic-byte and UTF-8 tests.
4. **Hinglish / Devanagari text and very long unbroken lines** (WhatsApp exports, URLs) should chunk without exceeding the size limit or splitting a character in half; `।` should count as a sentence end. → Task 3 tests `splits on Devanagari danda` and `hard-splits a 3000-char line without breaking surrogate pairs`.
5. **The server stops mid-job** (dev restart, platform timeout) should not leave a source stuck in `processing` forever. Rows that have been `processing` for over 10 minutes show **Retry**. → Task 8 UI rule, plus Task 6 test `reprocess replaces chunks atomically`.

---

## File Structure

| File | Responsibility |
|---|---|
| `supabase/schema.sql` (append section "Stage 2A") | New `raw_inputs` columns, status check, dedupe indexes, `replace_document_chunks()` RPC |
| `src/lib/knowledge/schema.ts` | **Shared (client-safe)**: tags, limits, zod input schemas, `KnowledgeSource` public type |
| `src/lib/knowledge/text.ts` | `normalizeText`, `chunkText`, `estimateTokens` (pure) |
| `src/lib/knowledge/files.ts` | `sha256Hex`, `sanitizeFilename`, `validateTextFile`, `validateAudioFile`, `storagePathFor` (pure) |
| `src/lib/knowledge/retry.ts` | `withRetry` + `HttpError` (pure, injectable sleep) |
| `src/lib/knowledge/providers.ts` | `embedBatch` (Gemini), `transcribeAudio` (Groq). Take an injectable `fetch` |
| `src/lib/knowledge/pipeline.ts` | `createSource`, `processSource`, `deleteSource`, `listSources`. Injected `KnowledgeDeps` |
| `src/lib/knowledge/deps.ts` | Real `KnowledgeDeps` built on Supabase + providers + config (server only) |
| `src/lib/api.ts` | `adminRoute()` wrapper: origin check, admin check, error mapping, `UserError` |
| `src/app/api/admin/knowledge/text/route.ts` | `POST` pasted text |
| `src/app/api/admin/knowledge/upload/route.ts` | `POST` multipart `.txt` / audio |
| `src/app/api/admin/knowledge/sources/[id]/route.ts` | `DELETE` source |
| `src/app/api/admin/knowledge/sources/[id]/reprocess/route.ts` | `POST` retry |
| `src/app/admin/knowledge/page.tsx` | Server page: header + `<IngestPanel/>` + `<SourcesTable/>` |
| `src/app/admin/knowledge/ingest-panel.tsx` | Client: 3 tabs (Paste / .txt / Voice) |
| `src/app/admin/knowledge/sources-table.tsx` | Client: list, status, preview, retry, delete, 3 s polling while busy |
| `src/app/admin/admin-nav.tsx` | Move "Knowledge base" from *Coming next* to live items |
| `src/app/admin/settings/integration-card.tsx`, `src/app/admin/page.tsx`, `src/components/ui.tsx` | Badge fix |
| `next.config.ts` | `experimental.proxyClientMaxBodySize: "26mb"` |
| `tests/knowledge-*.test.mts` | Unit tests per module |

---

### Task 1: Database & Storage — verify, then extend schema

**Verified today (read-only query, 2026-12-02):** `raw_inputs` = 0 rows, `document_chunks` = 0 rows. Bucket `raw-sources` is private, 25 MB limit, MIME allow-list includes `text/plain audio/mpeg audio/mp4 audio/x-m4a audio/ogg audio/wav audio/x-wav audio/webm`. Embedding setting `{model:"gemini-embedding-001", dimensions:768}`. Existing RLS is admin-only `for all`. The HNSW cosine index exists. `unique(raw_input_id, chunk_index)` already serves as the FK lookup index, and service_role has `grant all`. **Gaps found:** no `content_hash`/`file_hash` (no dedupe), no `source_tag`, no `chunk_count`, the status enum lacks `indexed`, and there's no way to swap chunks atomically from supabase-js.

**Files:**
- Modify: `supabase/schema.sql` (insert a new section before the "Server (service_role) access" block, so the grants below it cover the new function)

**Interfaces — Produces:**
- Columns on `public.raw_inputs`: `source_tag text not null default 'other'` (check in the 7 tags), `content_hash text`, `file_hash text`, `original_filename text`, `chunk_count integer not null default 0`, `indexed_at timestamptz`, `processing_started_at timestamptz`.
- Status check: `status in ('pending','processing','indexed','failed')`. Migrate with `update ... set status='indexed' where status='processed'` *before* swapping the constraint (`raw_inputs_status_check`).
- `create unique index if not exists uq_raw_inputs_content_hash on public.raw_inputs (content_hash) where content_hash is not null;` and the same for `file_hash` (`uq_raw_inputs_file_hash`).
- `public.replace_document_chunks(p_raw_input_id uuid, p_model text, p_chunks jsonb) returns integer`: `language plpgsql`, `security invoker`, `set search_path = ''`. In one transaction it: deletes existing chunks for the id, inserts from `jsonb_to_recordset(p_chunks) as x(chunk_index int, content text, token_count int, embedding text, metadata jsonb)` with `x.embedding::extensions.vector(768)`, and updates `raw_inputs` to `status='indexed', chunk_count=<n>, indexed_at=now(), error=null`. It raises an exception if the row is missing. It returns the count. `revoke all ... from public, anon, authenticated; grant execute ... to service_role;`

- [ ] **Step 1:** Append the section with all statements idempotent (`add column if not exists`, `drop constraint if exists`, `create or replace`).
- [ ] **Step 2 (user action):** Ask the user to paste the full `supabase/schema.sql` into the Supabase SQL Editor and run it. Expected: "Success. No rows returned".
- [ ] **Step 3: Verify.** Run `node --env-file=.env.local scripts/verify-kb-schema.mjs` (create it. It selects the new columns with `limit 0` and calls `replace_document_chunks` with a random uuid, expecting the "raw input not found" error, not "function does not exist"). Expected output: `columns ok · rpc ok · bucket private 26214400`.
- [ ] **Step 4: Commit** `feat(db): stage 2A ingestion columns, dedupe indexes, atomic chunk RPC`.

---

### Task 2: Fix "DISABLED" badge mismatch on `/admin/settings`

**Root cause (verified in DB):** Gemini and Groq are `enabled:false` with `last_test_status:"ok"`. The card computes `status = !i.enabled ? "disabled" : i.last_test_status`, so the passing test is hidden behind "DISABLED". Separately, flipping the toggle only changes local state, so the badge contradicts the toggle until Save. Testing never enables anything.

**Files:**
- Modify: `src/components/ui.tsx` (`StatusBadge`), `src/app/admin/settings/integration-card.tsx`, `src/app/admin/page.tsx`

**Interfaces — Produces:** `StatusBadge({ status: "ok"|"error"|"untested", off?: boolean })`. The badge always shows the test result. When `off`, it adds a trailing muted `· off` segment. The `"disabled"` variant is removed.

- [ ] **Step 1:** `IntegrationCard`: render `<StatusBadge status={i.last_test_status} off={!i.enabled} />`. If `!i.enabled && i.last_test_status === "ok" && !dirty`, show `<Notice kind="info">Connection works but this integration is switched off — turn it on and Save to use it.</Notice>`. After a passing test on a disabled card, set the test status text to `…· turn it on and Save to use it`.
- [ ] **Step 2:** Overview `src/app/admin/page.tsx`: same badge call.
- [ ] **Step 3: Verify** `npm run typecheck && npx eslint src`. In the browser, Gemini shows `CONNECTED · off` plus the info notice. Toggle on → Save → `CONNECTED` and the notice disappears.
- [ ] **Step 4: Commit** `fix(settings): show test result and on/off state separately`.

---

### Task 3: Text normalisation & paragraph/sentence-aware chunker

**Files:** Create `src/lib/knowledge/text.ts`, `tests/knowledge-text.test.mts`

**Interfaces — Produces:**
- `export const CHUNK_SIZE = 800; export const CHUNK_OVERLAP = 150;`
- `normalizeText(raw: string): string`: NFC. Strip BOM. CRLF/CR→LF. Remove control chars except `\n`/`\t`. Tabs and runs of spaces → one space. Trim each line. 3+ newlines → 2. Trim the whole string.
- `chunkText(text: string, opts?: { size?: number; overlap?: number }): { index: number; content: string }[]`. Input is already normalised. Returns `[]` for empty input.
- `estimateTokens(s: string): number` = `Math.ceil(s.length / 4)`.

Algorithm (decided here; the tests pin it): split into paragraphs on `\n\n`. A paragraph longer than `size` is split into sentences with `/(?<=[.!?।])\s+/`. A sentence longer than `size` is hard-split at the last whitespace before `size`, or at `size` itself if there's none, using `Array.from` so surrogate pairs stay whole. Pack units greedily, joining with `\n\n` between paragraphs and a space within one, while `len ≤ size`. Each new chunk starts with an overlap: the shortest run of whole trailing sentences (else words) of the previous chunk whose length ≥ `overlap`, capped at `overlap * 2`. Never emit a chunk that is only overlap.

- [ ] **Step 1: Write failing tests**
```ts
test("normalizes whitespace, CRLF, BOM, control chars", () => {
  assert.equal(normalizeText("\uFEFFa \t b\r\n\r\n\r\n\r\nc\u0007 "), "a b\n\nc");
});
test("short text → single chunk index 0", () => {
  assert.deepEqual(chunkText("Hello world."), [{ index: 0, content: "Hello world." }]);
});
test("no chunk exceeds size + overlap cap; indexes are 0..n-1", () => {
  const t = Array.from({ length: 40 }, (_, i) => `Sentence number ${i} talks about venue booking rules.`).join(" ");
  const c = chunkText(t);
  assert.ok(c.length > 1);
  c.forEach((x, i) => { assert.equal(x.index, i); assert.ok(x.content.length <= 800 + 300); });
});
test("consecutive chunks overlap by >=150 chars of whole sentences", () => {
  const t = Array.from({ length: 40 }, (_, i) => `Rule ${i}: guests must confirm by Friday.`).join(" ");
  const [a, b] = chunkText(t);
  const head = b.content.slice(0, 150);
  assert.ok(a.content.includes(head));
  assert.match(b.content, /^Rule \d+:/);
});
test("prefers paragraph boundaries", () => {
  const p = "x".repeat(500);
  const c = chunkText(`${p}\n\n${p}`);
  assert.equal(c[0].content, p);
});
test("splits on Devanagari danda", () => {
  const t = Array.from({ length: 30 }, () => "यह नियम बहुत ज़रूरी है।").join(" ");
  assert.ok(chunkText(t).every((c) => c.content.length <= 1100));
});
test("hard-splits a 3000-char line without breaking surrogate pairs", () => {
  const c = chunkText("😀".repeat(1500));
  assert.ok(c.length >= 3);
  c.forEach((x) => assert.ok(!/[\uD800-\uDBFF]$/.test(x.content)));
});
test("empty / whitespace-only input → []", () => {
  assert.deepEqual(chunkText(normalizeText(" \n\n ")), []);
});
```
- [ ] **Step 2:** `npm test` → FAIL (module not found).
- [ ] **Step 3:** Implement `text.ts` (pure; no `server-only` needed).
- [ ] **Step 4:** `npm test` → all PASS.
- [ ] **Step 5: Commit** `feat(knowledge): text normaliser and overlapping chunker`.

---

### Task 4: File validation, sanitisation, hashing, storage paths

**Files:** Create `src/lib/knowledge/schema.ts` (constants + types, also used by later tasks), `src/lib/knowledge/files.ts`, `tests/knowledge-files.test.mts`

**Interfaces — Produces:**
- `schema.ts` (client-safe): `SOURCE_TAGS = ["whatsapp","slack","granola","sop","email","meeting","other"] as const`. `SOURCE_TAG_LABELS: Record<SourceTag,string>`. `LIMITS = { textChars: 200_000, textFileBytes: 2_097_152, audioBytes: 26_214_400, title: 160 }`. `AUDIO_EXTS = ["mp3","wav","m4a","webm","ogg"] as const`. `pasteSchema = z.object({ title: z.string().trim().min(1).max(160), source_tag: z.enum(SOURCE_TAGS), text: z.string().min(1).max(200_000) })`. `uploadMetaSchema = z.object({ kind: z.enum(["text_file","voice_note"]), title: z.string().trim().max(160).optional(), source_tag: z.enum(SOURCE_TAGS) })`. `type KnowledgeStatus = "pending"|"processing"|"indexed"|"failed"`. `type KnowledgeSource = { id; source_type: "manual"|"text_file"|"voice_note"; source_tag: SourceTag; title: string; status: KnowledgeStatus; error: string|null; chunk_count: number; size_bytes: number|null; mime_type: string|null; preview: string|null /* first 400 chars of content_text */; metadata: { duration_s?: number; language?: string; original_filename?: string }; created_at: string; processing_started_at: string|null; indexed_at: string|null }`.
- `files.ts` (server-only):
  - `sha256Hex(data: string | Uint8Array): string`
  - `sanitizeFilename(name: string): string`: basename only (split on `/` and `\`), NFC, drop control chars and `<>:"|?*`, collapse spaces, strip leading dots, max 120 chars, fallback `"untitled"`.
  - `validateTextFile(name: string, bytes: Uint8Array): { ok: true; text: string } | { ok: false; error: string }`: extension `.txt` (case-insensitive) · size 1..2 MB · decode with `new TextDecoder("utf-8", { fatal: true })` · reject if it contains `\u0000` · reject known binary magic (`MZ`, `%PDF`, `PK\x03\x04`, `\x7fELF`).
  - `validateAudioFile(name: string, bytes: Uint8Array): { ok: true; ext: AudioExt; mime: string } | { ok: false; error: string }`: extension in `AUDIO_EXTS` · size 1..25 MB · **magic bytes must match the extension**: mp3 = `ID3` or frame sync `0xFF 0xE0-mask`. wav = `RIFF....WAVE`. m4a = `ftyp` at offset 4. webm = `1A 45 DF A3`. ogg = `OggS`. The MIME type is derived from the extension (`audio/mpeg`, `audio/wav`, `audio/mp4`, `audio/webm`, `audio/ogg`). The browser-sent type is ignored.
  - `storagePathFor(sourceType: "text_file"|"voice_note", id: string, ext: string, now = new Date()): string` → `` `${sourceType}/${yyyy}/${mm}/${id}.${ext}` ``. Throws unless `id` is a uuid and `ext` matches `/^[a-z0-9]{2,4}$/`.

- [ ] **Step 1: Write failing tests**
```ts
test("sanitizeFilename strips traversal and junk", () => {
  assert.equal(sanitizeFilename("../../etc/passwd"), "passwd");
  assert.equal(sanitizeFilename("C:\\Users\\a\\..\\note<1>.txt"), "note1.txt");
  assert.equal(sanitizeFilename("...hidden"), "hidden");
  assert.equal(sanitizeFilename(""), "untitled");
});
test("validateTextFile accepts UTF-8 Hinglish", () => {
  const r = validateTextFile("a.TXT", new TextEncoder().encode("Namaste 🙏 यह test है"));
  assert.ok(r.ok && r.text.includes("यह"));
});
test("validateTextFile rejects wrong ext, empty, oversize, binary, invalid UTF-8", () => {
  assert.equal(validateTextFile("a.md", enc("x")).ok, false);
  assert.equal(validateTextFile("a.txt", new Uint8Array()).ok, false);
  assert.equal(validateTextFile("a.txt", new Uint8Array(2_097_153)).ok, false);
  assert.equal(validateTextFile("a.txt", Uint8Array.from([0x4d, 0x5a, 0x90, 0])).ok, false);
  assert.equal(validateTextFile("a.txt", Uint8Array.from([0xff, 0xfe, 0x41, 0x00])).ok, false);
});
test("validateAudioFile checks magic bytes against extension", () => {
  const wav = Uint8Array.from([...enc("RIFF"), 0, 0, 0, 0, ...enc("WAVE")]);
  assert.deepEqual(validateAudioFile("v.wav", wav), { ok: true, ext: "wav", mime: "audio/wav" });
  assert.equal(validateAudioFile("v.mp3", wav).ok, false);              // renamed file
  assert.equal(validateAudioFile("v.flac", wav).ok, false);             // ext not allowed
  assert.equal(validateAudioFile("v.ogg", enc("OggS....")).ok, true);
  assert.equal(validateAudioFile("v.m4a", Uint8Array.from([0,0,0,0x20, ...enc("ftypM4A ")])).ok, true);
});
test("storagePathFor never uses user input", () => {
  const id = "3f1c2b9e-1111-4222-8333-944455556666";
  assert.equal(storagePathFor("voice_note", id, "m4a", new Date("2026-12-02")), `voice_note/2026/12/${id}.m4a`);
  assert.throws(() => storagePathFor("voice_note", "../x", "m4a"));
});
test("sha256Hex is stable", () => {
  assert.equal(sha256Hex("abc"), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
});
```
- [ ] **Step 2:** `npm test` → FAIL. **Step 3:** Implement. **Step 4:** `npm test` → PASS.
- [ ] **Step 5: Commit** `feat(knowledge): strict file validation, sanitised paths, sha256`.

---

### Task 5: Retry helper + Gemini embedding + Groq transcription clients

**Files:** Create `src/lib/knowledge/retry.ts`, `src/lib/knowledge/providers.ts`, `tests/knowledge-providers.test.mts`

**Interfaces — Produces:**
- `class HttpError extends Error { status: number; retryAfterMs?: number }`
- `withRetry<T>(fn: (attempt: number) => Promise<T>, opts?: { attempts?: number /*5*/; baseMs?: number /*1000*/; maxMs?: number /*30000*/; sleep?: (ms: number) => Promise<void> }): Promise<T>`. Retries on `HttpError` with status 408/429/500/502/503/504, `TypeError` (network) and `TimeoutError`. The wait is `retryAfterMs` if set, else `min(maxMs, baseMs·2^(attempt-1)) ± 20% jitter`. Other errors are rethrown immediately.
- `embedBatch(texts: string[], o: { apiKey: string; model: string; title?: string; fetchImpl?: typeof fetch; sleep?: … }): Promise<number[][]>`. Splits into batches of **100**. `POST https://generativelanguage.googleapis.com/v1beta/models/${model}:batchEmbedContents`, header `x-goog-api-key`, body `{ requests: texts.map(t => ({ model: \`models/${model}\`, content: { parts: [{ text: t }] }, taskType: "RETRIEVAL_DOCUMENT", title, outputDimensionality: 768 })) }`, timeout 60 s per call. Parses `Retry-After` on 429. **Validates** that `embeddings.length === batch.length` and each `values.length === 768`. If not, it throws `Error("Embedding service returned an unexpected shape")`. L2-normalises each vector (Google's guidance for truncated dimensions).
- `transcribeAudio(bytes: Uint8Array, o: { apiKey: string; filename: string; mime: string; fetchImpl?: typeof fetch; sleep?: … }): Promise<{ text: string; durationS: number | null; language: string | null }>`. Multipart `POST https://api.groq.com/openai/v1/audio/transcriptions` with `model=whisper-large-v3-turbo`, `response_format=verbose_json`, `temperature=0`. Timeout 120 s. Empty `text` → `Error("No speech detected in the audio")`.
- Provider errors carry only the status code and a fixed message (`"Gemini embedding failed (HTTP 400)"`). Response bodies are never surfaced.

- [ ] **Step 1: Write failing tests** with a fake `fetchImpl` and `sleep: async () => {}`:
  - `withRetry retries 429 then succeeds; honours retryAfterMs` (assert sleep called with 2000 when `retryAfterMs: 2000`)
  - `withRetry does not retry 400`. `withRetry gives up after 5 attempts`
  - `embedBatch splits 250 texts into 3 calls of 100/100/50 and preserves order`
  - `embedBatch sends outputDimensionality 768 and taskType RETRIEVAL_DOCUMENT` (inspect request body)
  - `embedBatch rejects a 3072-dim response`. `embedBatch output vectors have L2 norm ≈ 1`
  - `transcribeAudio posts model whisper-large-v3-turbo and returns text/duration/language`
  - `transcribeAudio error message never contains the API key or response body` (fake 401 whose body echoes the key)
- [ ] **Step 2:** FAIL. **Step 3:** Implement. **Step 4:** PASS.
- [ ] **Step 5: Commit** `feat(knowledge): gemini batch embeddings + groq whisper with retry`.

---

### Task 6: Ingestion pipeline (create → process → atomic swap; delete; list)

**Files:** Create `src/lib/knowledge/pipeline.ts`, `src/lib/knowledge/deps.ts`, `tests/knowledge-pipeline.test.mts`

**Interfaces:**
- Consumes: `normalizeText`, `chunkText`, `estimateTokens` (T3). `sha256Hex`, `storagePathFor`, `sanitizeFilename` (T4). `embedBatch`, `transcribeAudio` (T5). `KnowledgeSource`, `SourceTag` (T4).
- Produces:
```ts
export type KnowledgeDeps = {
  findByHash(col: "content_hash" | "file_hash", hash: string): Promise<{ id: string; title: string; status: KnowledgeStatus } | null>;
  insertSource(row: NewSourceRow): Promise<string>;                 // returns id; maps PG 23505 → DuplicateError
  updateSource(id: string, patch: Record<string, unknown>): Promise<void>;
  getSource(id: string): Promise<SourceRow | null>;                 // includes content_text, storage_path
  uploadObject(path: string, bytes: Uint8Array, mime: string): Promise<void>;   // upsert:false
  downloadObject(path: string): Promise<Uint8Array>;
  removeObject(path: string): Promise<void>;
  deleteSourceRow(id: string): Promise<boolean>;                    // cascade deletes chunks
  replaceChunks(id: string, model: string, chunks: ChunkRow[]): Promise<number>; // calls replace_document_chunks RPC
  embed(texts: string[], title: string): Promise<{ vectors: number[][]; model: string }>;
  transcribe(bytes: Uint8Array, filename: string, mime: string): Promise<{ text: string; durationS: number | null; language: string | null }>;
  list(): Promise<KnowledgeSource[]>;
};
export class UserError extends Error {}           // message is shown to the admin verbatim
export type CreateInput =
  | { kind: "manual"; title: string; sourceTag: SourceTag; text: string }
  | { kind: "text_file"; title?: string; sourceTag: SourceTag; filename: string; text: string; bytes: Uint8Array }
  | { kind: "voice_note"; title?: string; sourceTag: SourceTag; filename: string; ext: string; mime: string; bytes: Uint8Array };
export function createSource(deps: KnowledgeDeps, input: CreateInput, userId: string): Promise<{ id: string; reused: boolean }>;
export function processSource(deps: KnowledgeDeps, id: string): Promise<void>;   // never throws; records failure on the row
export function deleteSource(deps: KnowledgeDeps, id: string): Promise<{ storageWarning: boolean }>;
export function friendlyError(err: unknown): string;  // maps known errors to safe text
export function createKnowledgeDeps(): KnowledgeDeps;  // in deps.ts
```

**Behaviour decided here:**
- `createSource`
  - **manual / text_file:** normalise → if empty, `UserError("The text is empty after cleaning")`. Set `content_hash = sha256(normalised)`.
  - **voice:** `file_hash = sha256(bytes)`. `content_hash` is set later, after transcription.
  - **Dedupe:** `findByHash`. If the existing row is `failed` → return `{ id: existing.id, reused: true }` (the route re-runs `processSource`). Otherwise → `UserError(\`Already in your knowledge base as “${title}”\`)`.
  - Insert the row: `status:"pending"`, title defaults to the sanitised filename without its extension, `original_filename`, `size_bytes`, `mime_type`, `content_text` (text kinds). Then for files, `uploadObject(storagePathFor(...))` and `updateSource(id, { storage_path })`. If the upload fails → delete the row, throw `UserError("Could not store the file — please try again")`.
- `processSource`
  - Set `processing` + `processing_started_at=now()`.
  - Voice without `content_text`: `downloadObject` → `transcribe`. Store `content_text` and `metadata.{duration_s,language,transcription_model:"whisper-large-v3-turbo"}`. Compute `content_hash` of the normalised transcript. If another row already has that hash → `failed`, "Same content as “‹title›” — not embedded twice".
  - `chunkText` → if 0 chunks → `failed`. `embed()` all chunks.
  - `replaceChunks` with `metadata: { source_type, source_tag, title, chunk_index }`, `token_count`.
  - Any throw → `updateSource(id, { status:"failed", error: friendlyError(e) })`. Chunks are untouched because the swap is the single last step.
- `friendlyError`: `"Integration \"gemini\" is disabled…"` → "Turn on Google Gemini in Settings & Integrations, then retry". Same for Groq. `HttpError 429` → "Rate limited by ‹provider› — retry in a minute". `UserError` → its message. Anything else → "Processing failed — retry, or check the server log". Max 300 chars.
- `deleteSource`: `getSource` → `deleteSourceRow` (chunks cascade) → `removeObject(storage_path)` if any. A storage failure is logged and returns `{ storageWarning: true }`. The knowledge is gone either way.

- [ ] **Step 1: Write failing tests** with an in-memory fake `KnowledgeDeps`:
  - `manual paste → indexed with chunk_count and metadata on every chunk`
  - `dedupes identical normalised text` (`"a  b"` then `"a b\n"` → second throws `UserError /Already in your knowledge base/`)
  - `retries a failed duplicate instead of rejecting`
  - `voice note: transcribes, stores transcript + duration, then indexes`
  - `marks failed with a friendly message when the provider is disabled` (fake `embed` throws `Error('Integration "gemini" is disabled in Admin → Settings')` → status `failed`, error `/Turn on Google Gemini/`, `replaceChunks` never called)
  - `embedding failure leaves existing chunks untouched` (pre-seed 3 chunks, `embed` throws → still 3)
  - `reprocess replaces chunks atomically` (process twice → `replaceChunks` called twice, final count = new count, no duplicate indexes)
  - `upload failure removes the inserted row`
  - `delete removes row and storage object; storage failure → storageWarning true`
  - `friendlyError never leaks raw provider text` (`new Error("HTTP 400: key=AIzaSECRET")` → generic message)
- [ ] **Step 2:** FAIL. **Step 3:** Implement `pipeline.ts`. Then implement `deps.ts` using `createAdminClient()`, the bucket `"raw-sources"`, `getSettings("embedding")`, `getSecret("gemini"|"groq","api_key")`, and `rpc("replace_document_chunks", { p_raw_input_id, p_model, p_chunks })` with `embedding: \`[${v.join(",")}]\``. `list()` selects the public columns plus `left(content_text, 400)` via a computed select, ordered by `created_at desc`, limit 200. **Step 4:** PASS + `npm run typecheck`.
- [ ] **Step 5: Commit** `feat(knowledge): ingestion pipeline with dedupe, status tracking, atomic chunk swap`.

---

### Task 7: Admin API routes (`/api/admin/knowledge/*`) + request hardening

**Files:** Create `src/lib/api.ts`, `tests/api-guard.test.mts`, the four `route.ts` files listed in File Structure. Modify `next.config.ts`.

**Interfaces:**
- Consumes: `getAdmin()` (`src/lib/auth.ts`). `createSource`, `processSource`, `deleteSource`, `UserError`, `createKnowledgeDeps` (T6). `pasteSchema`, `uploadMetaSchema`, `LIMITS` (T4). `validateTextFile`, `validateAudioFile`, `sanitizeFilename` (T4).
- Produces:
  - `isSameOrigin(req: Request): boolean`: the `Origin` header must be present and its host must equal the `Host` header (or `X-Forwarded-Host`). If `Origin` is missing, fall back to `Sec-Fetch-Site === "same-origin"`.
  - `adminRoute(handler: (req: Request, ctx: { admin: AdminUser; params: Record<string,string> }) => Promise<Response>)`. It returns a Next route function that: non-same-origin → 403 `{ok:false,error:"Cross-site request blocked"}` · no admin → 401 `{ok:false,error:"Not authorized"}` · `UserError` → 400 with its message · `ZodError` → 400 with the first issue · anything else → `console.error("[knowledge]", redact(...))` and 500 `{ok:false,error:"Internal error"}`.
  - `json(data: ActionResult<unknown>, status = 200): Response`. Sets `Cache-Control: no-store`.

**Routes (all `export const maxDuration = 300`. No `dynamic`/`revalidate` exports, per Next 16 + cacheComponents):**
- `POST /api/admin/knowledge/text`: JSON → `pasteSchema` → `createSource` → `after(() => processSource(deps, id))` → `202 {ok:true, data:{id}, message:"Queued — indexing in the background"}`.
- `POST /api/admin/knowledge/upload`: reject with `413` if `Content-Length` > 26 MB. Then `req.formData()` → `uploadMetaSchema` on the fields → `file` must be a `File` → `bytes = new Uint8Array(await file.arrayBuffer())`. `kind` decides `validateTextFile` vs `validateAudioFile` → `createSource` → `after(processSource)` → 202.
- `POST /api/admin/knowledge/sources/[id]/reprocess`: uuid check → the row must be `failed`, or `processing` with `processing_started_at` older than 10 min (else `UserError("Already processing")`) → `after(processSource)` → 202.
- `DELETE /api/admin/knowledge/sources/[id]`: uuid check → `deleteSource` → 200, with message `"Deleted"` or `"Deleted (stored file could not be removed — it's private and harmless)"`.
- `next.config.ts`: add `experimental: { proxyClientMaxBodySize: "26mb" }`. Without it, `src/proxy.ts` truncates bodies at 10 MB.

- [ ] **Step 1: Write failing tests** for the pure parts of `src/lib/api.ts`: `isSameOrigin` (same host ✓, other host ✗, missing Origin + `Sec-Fetch-Site: same-origin` ✓, missing both ✗), and the error mapping (call the wrapper with a stub `getAdmin` injected via an optional second arg `{ getAdmin }`. Assert 401 / 400 / 500 bodies, and that the 500 body never contains the thrown message).
- [ ] **Step 2:** FAIL. **Step 3:** Implement `api.ts` + routes + config. **Step 4:** `npm test && npm run typecheck && npx eslint src` → PASS.
- [ ] **Step 5: Smoke with the dev server running:** `curl -s -X POST localhost:3000/api/admin/knowledge/text -H "Origin: http://localhost:3000" -H "Content-Type: application/json" -d "{}"` → `401 {"ok":false,"error":"Not authorized"}`. `curl ... -H "Origin: https://evil.example"` → `403`.
- [ ] **Step 6: Commit** `feat(api): admin knowledge routes with origin + admin guard`.

---

### Task 8: `/admin/knowledge` UI — Ingest & Sources

**Files:** Create `src/app/admin/knowledge/page.tsx`, `ingest-panel.tsx`, `sources-table.tsx`. Modify `src/app/admin/admin-nav.tsx`.

**Interfaces — Consumes:** `listSources` via `createKnowledgeDeps().list()` (server, after `requireAdmin()`). `KnowledgeSource`, `SOURCE_TAGS`, `SOURCE_TAG_LABELS`, `LIMITS`, `AUDIO_EXTS` (T4). UI primitives from `src/components/ui.tsx`. Integration enabled flags via `getIntegration("gemini"|"groq")`.

**Decided UI behaviour:**
- Nav: add `{ href: "/admin/knowledge", label: "Knowledge base" }` to `items` and remove it from `soon`.
- Page header follows the existing pattern: mono eyebrow "Knowledge", gradient title "Knowledge base", one-line description. The body sits in `<Suspense>` with a glass skeleton, the same as `settings/page.tsx`.
- If Gemini is not enabled: `<Notice kind="error">` "Embeddings need Google Gemini switched on — open Settings & Integrations", with a link. Show the same for Groq on the Voice tab only. The forms still render, but submit is disabled with a `title` explaining why.
- `IngestPanel`: segmented tabs **Paste text / .txt file / Voice note**. Common fields: Title (required for paste; optional for files, defaulting to the filename) and Source tag `<Select>`. Paste: `<Textarea rows={10}>` with a live `n / 200,000` counter. Files: `<input type="file" accept=".txt,text/plain">` or `accept=".mp3,.wav,.m4a,.webm,.ogg,audio/*"`, with a client-side size pre-check that only gives a faster error (the server re-validates). Submit uses `fetch` (multipart for files) → shows the `Notice` → `router.refresh()`.
- `SourcesTable`: columns Title (+ type icon chip `paste`/`txt`/`voice`) · Tag `Chip` · Status pill (`indexed` green, `processing`/`pending` violet with pulsing dot, `failed` red with the error on hover/expand) · Chunks (mono) · Size (mono, human-readable) · Added (relative). The row expands to show `preview`. Voice rows label it "Transcript" and show `duration_s` and `language` chips.
- Actions: **Retry** (when failed, or processing > 10 min) and **Delete**. Delete uses the two-step inline confirm, the same pattern as `integration-card.tsx`.
- Polling: while any row is `pending`/`processing`, call `router.refresh()` every 3 s in a `useEffect`. Stop when none are left.
- Empty state: dashed box "No sources yet — paste text, drop a .txt or upload a voice note above."

- [ ] **Step 1:** Build page, panel and table. **Step 2:** `npm run typecheck && npx eslint src && npm test` → PASS.
- [ ] **Step 3: Commit** `feat(admin): knowledge base ingest & sources UI`.

---

### Task 9: End-to-end verification with real providers

**Precondition (user):** In Settings, turn **Google Gemini** and **Groq** on and Save (both are currently off).

- [ ] **Step 1:** `npm run dev`. Signed in at `/admin/knowledge`:
  - Paste ~3,000 chars of Hinglish SOP text, tag `sop` → status goes `processing` → `indexed`, chunks ≈ 4–5.
  - Paste the same text with extra spaces → "Already in your knowledge base as …".
  - Upload a `.txt` → indexed. Upload a `.exe` renamed `.txt` → rejected, and no Storage object is created.
  - Upload a short `.m4a`/`.webm` voice note → transcript preview shown, indexed.
  - Turn Gemini off → paste new text → `failed` "Turn on Google Gemini…" → turn it on → **Retry** → `indexed`.
  - Delete the voice source → row gone, chunks gone, Storage object gone.
- [ ] **Step 2: DB check** `node --env-file=.env.local scripts/verify-kb-schema.mjs --stats` → prints per-source `chunk_count` equal to the actual `document_chunks` count, all embeddings non-null, `vector_dims = 768`, and the Storage object count equal to the number of file-backed rows.
- [ ] **Step 3: Retrieval sanity:** in the same script (`--probe "<question>"`), embed the question with `taskType: RETRIEVAL_QUERY`, call `match_document_chunks`, and print the top 3 contents. The pasted SOP chunk ranks first.
- [ ] **Step 4:** Update `README.md` "How config works" with the knowledge module rows. **Commit** `docs: stage 2A knowledge ingestion`.
