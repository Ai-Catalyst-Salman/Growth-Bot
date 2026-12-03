# Vaishnavi Brain OS

Next.js 16 (App Router, Cache Components) + TypeScript + Tailwind 4 + Supabase Postgres/pgvector.

**Zero-code admin control:** only four bootstrap values live in `.env.local`. Every API key, external
DB/API/webhook, model choice, Slack behaviour and persona rule is managed from **Admin → Settings &
Integrations**, stored in Supabase, encrypted at rest (AES-256-GCM) and applied without a redeploy.

## Setup

1. **Env** — `cp .env.example .env.local` and fill in the Supabase URL, anon key, service-role key, and
   a fresh encryption key:
   ```bash
   node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"
   ```
   Back up `APP_ENCRYPTION_KEY` — if it's lost, saved secrets can't be decrypted (just re-enter them).
2. **Database** — Supabase Dashboard → SQL Editor → paste and run `supabase/schema.sql` (safe to re-run).
3. **Admin user** — Supabase Dashboard → Authentication → Users → *Add user* (email + password), then in SQL Editor:
   ```sql
   insert into public.admins (user_id, note)
   select id, 'owner' from auth.users where email = 'you@example.com'
   on conflict do nothing;
   ```
   Consider disabling public sign-ups (Authentication → Providers → Email) since only admins use this app.
4. `npm run dev` → http://localhost:3000 → sign in → **Settings & Integrations**.

## How config works

| Piece | Where |
|---|---|
| Encryption (AES-256-GCM, per-row AAD) | `src/lib/crypto.ts` |
| Runtime config loader + cache | `src/lib/config.ts` |
| Settings / provider schemas (shared) | `src/lib/settings-schema.ts` |
| Connection testers + SSRF guard | `src/lib/integrations/` |
| Admin server actions | `src/app/admin/settings/actions.ts` |
| Session refresh + /admin gate | `src/proxy.ts` (Next 16's replacement for middleware) |

- Server code reads config via `getRuntimeConfig()`, `getSettings("slack")`, `getSecret("gemini", "api_key")`
  or `getIntegrationSecrets(id)`.
- Cache: saves invalidate the local cache instantly; other server instances detect changes through
  `config_version` (bumped by DB triggers) within ~2 s.
- Secrets never reach the browser: `secret_ciphertext` columns aren't even selectable by the
  `authenticated` role; the UI only receives masked previews.
- Every page and server action re-checks `is_admin()` on the server — the proxy is only a redirect convenience.
- Custom integration endpoints/hosts that resolve to private/internal IPs are blocked (SSRF guard).

## Command Center (`/admin`)

Live, read-only telemetry: knowledge sources (ready / in progress / failed), searchable memory chunks
(split by paste / text file / voice), rules (approved / pending review), active persona + live updates (Stage 2C), a
build-stage strip, connected services, runtime models and the 5 latest sources. Data comes from
`src/lib/overview.ts` (head counts + tiny metadata selects, never document text or secrets) after the
admin check; any failed query shows `—` instead of a fake number, and a Supabase outage shows an
outage card instead of an error page (`requireAdminOrOutage()`).

## Knowledge base (Stage 2A)

**Admin → Knowledge base** (`/admin/knowledge`) ingests pasted text, `.txt` files (≤ 2 MB) and voice notes
(`.mp3 .wav .m4a .webm .ogg`, ≤ 25 MB). Requires **Google Gemini** (embeddings) and, for voice, **Groq**
(Whisper `whisper-large-v3-turbo`) to be switched **on** in Settings & Integrations.

Flow: validate (content-based: strict UTF-8 / audio magic bytes) → SHA-256 dedupe → private `raw-sources`
bucket at `{type}/{yyyy}/{mm}/{uuid}.{ext}` → *(voice)* transcribe → normalise → ~800-char chunks with
~150-char overlap → Gemini `batchEmbedContents` (768-dim, retry/backoff) → `replace_document_chunks()` swaps
the chunks and marks the source `indexed` in one transaction. Any failure marks it `failed` with a safe
message and leaves existing chunks untouched; failed (or > 10 min stuck) sources can be retried.

| Piece | Where |
|---|---|
| Chunker / normaliser | `src/lib/knowledge/text.ts` |
| Upload validation, hashing, storage paths | `src/lib/knowledge/files.ts` |
| Gemini embeddings + Groq transcription, retry | `src/lib/knowledge/providers.ts`, `retry.ts` |
| Pipeline (create / process / delete) | `src/lib/knowledge/pipeline.ts` (+ real wiring in `deps.ts`) |
| Admin API (origin check, admin check, safe errors) | `src/lib/api-core.ts`, `src/app/api/admin/knowledge/*` |
| Live checks | `node --env-file=.env.local scripts/verify-kb-schema.mjs [--stats] [--probe "question"]` |

## Rules (Stage 2B)

On `/admin/knowledge`, **Find rules** on a ready source asks the chat model (Settings → `llm`: Gemini
`gemini-3.5-flash-lite`, Groq `openai/gpt-oss-120b` fallback) for short, atomic rules. Source text is untrusted: it is fenced in a
random tag, the model has no tools, output is schema-checked, and a rule is kept only if its quoted
`evidence` really appears in the source. Every extracted rule lands as **pending**; re-scanning replaces
only that source's pending rules (`replace_pending_rules()`). A normalised `rule_hash` blocks duplicates
and stops rejected rules from being suggested again. Admins can approve, edit & approve, reject, delete,
or add a manual rule (approved, high priority by default). Deleting a source keeps its rules.

| Piece | Where |
|---|---|
| Prompt, evidence check, dedupe, fallback | `src/lib/rules/core.ts` (+ wiring in `deps.ts`, input schemas in `schema.ts`) |
| Admin API | `src/app/api/admin/rules/*`, `src/app/api/admin/knowledge/sources/[id]/extract-rules` |

## Scripts

`npm run dev` · `npm run build` · `npm run typecheck` · `npm run lint` · `npm test` (crypto, chunker, file validation, providers, pipeline, API guard)
