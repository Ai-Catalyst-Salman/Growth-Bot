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

## Scripts

`npm run dev` · `npm run build` · `npm run typecheck` · `npm run lint` · `npm test` (crypto tests)
