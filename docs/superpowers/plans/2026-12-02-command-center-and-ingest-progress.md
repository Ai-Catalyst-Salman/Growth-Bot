# Command Center Overview Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the two-card `/admin` overview with a dense **Growth Head Brain OS Command Center**: 4 KPI cards, a stage tracker, integrations/runtime cards, a recent-activity feed and quick actions. Everything is built from real, minimal queries. A Supabase outage shows a clean card.

**Architecture:** A server-only loader, `src/lib/overview.ts`, runs about 12 small queries in parallel (`head:true` counts plus two tiny selects) with the service-role client, only after the admin check. Pure helpers (`countOf`, `stages`, `compact`) are unit-tested. The page is a server component in `<Suspense>`; presentational pieces live in `src/app/admin/overview/`. No schema change, no new API route, no client JS beyond what exists.

**Tech Stack:** Next.js 16.4 (App Router, cacheComponents) · Supabase service role (after admin check) · `node --test`.

**Spec:** The user's request in this conversation, 2026-12-02 ("Upgrade /admin/overview … 4 compact cards …"). Supersedes the earlier draft of this file. Voice-note progress and the limits card are **out of scope** here.

## Global Constraints

- Route stays **`/admin`** (`src/app/admin/page.tsx`): that is the existing Overview and the nav link. *(The request's `/admin/overview` path doesn't exist. Ruling: no new route.)*
- **Minimal columns only.** Counts use `select("id", { count: "exact", head: true })`. Lists select only `id, title, source_type, status, chunk_count, created_at`. Never `content_text` (the request's `raw_text`), never `secret_ciphertext`.
- **Fallbacks:**
  - Stage 2A counts (sources, chunks) that fail show `—` ("unavailable"). Showing `0` there would lie about live data.
  - Stage 2B/2C cards fall back to `0` with their "Stage 2B next" / "Stage 2C" label, as requested.
  - supabase-js returns `count: null, error: null` for a missing table on `head:true`, so `null` is treated as a failure.
- **Rules Queue honesty:** `knowledge_rules` has no approval state today (only `is_active`). The card shows the **total** rule count plus "approved / pending arrive with Stage 2B". It does not relabel `is_active` as "approved".
- Real values only: Slack handle from the Slack integration's last test (`last_test_details.bot_user` → `@growth_head_ai`), grace windows / models from `getRuntimeConfig()`.
- **Outage:** `getAdmin()` already throws `ServiceUnavailableError` when Supabase is unreachable.
  - In production, Next replaces server error messages, so `admin/error.tsx` can't tell that apart and shows a misleading "Check that schema.sql…".
  - Fix: add `requireAdminOrOutage()` in `src/lib/auth.ts`. It returns `AdminUser | "unavailable"` and still redirects when signed out or not an admin.
  - The overview and the sidebar's `SignedInAs` render `<OutageCard/>` ("Can't reach Supabase right now — retry") instead of throwing.
- No secrets or stack traces reach the client: the page renders only counts, titles (React text), statuses and the existing masked-free public integration fields.
- Theme: existing `glass` cards, `Chip`, `StatusBadge`, gradient accents. **Load the `dataviz` skill before building the KPI cards.**

## Review Focus

1. **Supabase unreachable:** both the overview *and* the sidebar should render the outage card, not the generic error and not a redirect to login. → Task 1 test `requireAdminOrOutage maps ServiceUnavailableError → "unavailable"` (pure core), plus the Task 3 manual check.
2. **One query fails or a table is missing:** only that number becomes `—` / `0 (Stage 2B next)`, and the rest renders. → Task 1 tests `countOf null count → unavailable`, `snapshot survives a rejected query`.
3. **Empty KB** (0 sources): the cards show a call to action ("Add your first source") and the feed shows an empty state, with no division by zero in the indexed meter. → Task 1 test `indexed meter with 0 total`.
4. **Long titles, Hinglish, emoji** in the feed: truncated with `title=` tooltip, rendered as text only.
5. **Narrow screens:** the 4 cards go 4 → 2 → 1 columns, and the stage strip wraps to a vertical list under 640 px.

---

## Layout

```
RETRIEVAL CONSOLE
Command Center · Growth Head Brain OS                [+ Add Knowledge] [Manage Integrations]
┌ KNOWLEDGE BASE ────┐┌ VECTOR MEMORY ─────┐┌ RULES QUEUE ───────┐┌ PERSONA & LIVE ─────┐
│ 3 sources          ││ 10 vectors · 768d  ││ 0 rules            ││ Vaishnavi (default) │
│ ▕██████████▏ 3 idx ││ gemini-embedding-001│ approved/pending   ││ v1 · 4 guardrails   │
│ 0 processing·0 fail││ paste 5·txt 3·voice2││ with Stage 2B      ││ 0 live updates      │
│ Open knowledge →   ││                    ││ STAGE 2B · NEXT    ││ STAGE 2C            │
└────────────────────┘└────────────────────┘└────────────────────┘└─────────────────────┘
● 2A Ingestion & 768d ── ○ 2B Rule extraction & approval ── ○ 2C Persona, guardrails, live ── ○ Day 3 Slack
  LIVE                    NEXT                               PLANNED                          PLANNED · @growth_head_ai · 3m/1m
┌ Integrations ────────┐┌ Runtime ─────────────┐┌ Recent knowledge activity ─────────────────┐
│ Google Gemini  CONN. ││ chat  gemini-2.5-flash││ voice  Call 9462…    INDEXED  2 ch  2h ago │
│ Groq           CONN. ││ fallback llama-3.3-70b││ txt    Testign 1     INDEXED  3 ch  2h ago │
│ Slack Bot      CONN. ││ embed …-001 · 768d   ││ paste  testing       INDEXED  5 ch  3h ago │
│ Manage →             ││ slack DM·@ · 3m / 1m ││                         View all →         │
└──────────────────────┘└──────────────────────┘└────────────────────────────────────────────┘
```

## File Structure

| File | Responsibility |
|---|---|
| `src/lib/overview.ts` | `getOverview()` (server-only loader) + pure `countOf`, `assemble`, `stages`, `compact` |
| `src/lib/auth.ts` | add `requireAdminOrOutage()` (core logic in pure `src/lib/auth-errors.ts` → `classifyAdmin`) |
| `src/app/admin/page.tsx` | page shell, header + quick actions, `<Suspense>` |
| `src/app/admin/overview/{kpi-cards,stage-strip,ops-cards,activity-feed,outage-card}.tsx` | presentational server components |
| `src/app/admin/layout.tsx` | `SignedInAs` uses `requireAdminOrOutage` |
| `tests/overview.test.mts` | unit tests for the pure parts |

---

### Task 1: Telemetry loader + outage-safe admin check

**Interfaces — Produces:**
```ts
// src/lib/overview.ts
export type Count = number | null;                       // null = unavailable
export function countOf(r: { count: number | null; error: unknown }): Count;   // error or null count → null
export type Overview = {
  kb: { total: Count; indexed: Count; inFlight: Count; failed: Count };
  vectors: { total: Count; byType: { manual: Count; text_file: Count; voice_note: Count }; model: string; dims: 768 };
  rules: { total: number };                               // fallback 0
  persona: { name: string | null; version: number | null; guardrails: number; liveUpdates: number };  // fallbacks null/0
  slack: { handle: string | null; channelMin: number; dmMin: number; dm: boolean; mention: boolean };
  integrations: PublicIntegration[]; runtime: RuntimeSettings;
  recent: { id: string; title: string; source_type: SourceType; status: KnowledgeStatus; chunk_count: number; created_at: string }[];
  stages: { id: "2A" | "2B" | "2C" | "D3"; title: string; state: "live" | "attention" | "next" | "planned"; detail: string }[];
};
export function assemble(settled: PromiseSettledResult<unknown>[] /* fixed order */, ctx: { integrations; runtime }): Overview;
export function stages(i: { geminiOn: boolean; indexed: Count; failed: Count; slackHandle: string | null; grace: string }): Overview["stages"];
export function compact(n: Count): string;                // null→"—", 950, 10.2k, 1.2M
export async function getOverview(): Promise<Overview>;  // call only after the admin check
// src/lib/auth-errors.ts (pure) + src/lib/auth.ts
export async function classifyAdmin<T>(get: () => Promise<T | null>): Promise<T | "unavailable" | null>;
export async function requireAdminOrOutage(): Promise<AdminUser | "unavailable">;   // redirects when null
```
**Queries (all parallel via `Promise.allSettled`):**
- raw_inputs: total, `status=indexed`, `status in (pending,processing)`, `status=failed`.
- document_chunks: total, plus `metadata->>source_type` = `manual` / `text_file` / `voice_note`.
- knowledge_rules: total.
- persona_config: `is_active=true`, select `name, version, guardrails` limit 1.
- live_updates: `is_active=true`, `starts_at<=now`, `(expires_at is null or expires_at>now)`, count.
- raw_inputs: latest 5, minimal columns.

**Stage rules:**
- 2A: `live` when Gemini is on and indexed ≥ 1. `attention` when Gemini is off ("Gemini switched off") or failed > 0 ("n failed").
- 2B: `next`.
- 2C: `planned`.
- D3: `planned`, detail ``@handle · 3m / 1m``.
- Titles are exactly the four from the request.

- [ ] Step 1 (RED), `tests/overview.test.mts`:
  - `countOf null count → unavailable`
  - `countOf error → unavailable`
  - `snapshot survives a rejected query` (only that field is null, or 0 for rules/persona)
  - `rules and live updates fall back to 0`
  - `stages: 2A live / attention(gemini off) / attention(failed); 2B next; D3 shows handle + grace`
  - `compact: null→— · 950 · 10.2k · 1.2M`
  - `indexed meter with 0 total` (helper `pct(indexed,total)` → 0, no NaN)
  - `classifyAdmin maps ServiceUnavailableError → "unavailable", null → null, user → user, other errors rethrow`
- [ ] Step 2: run `npm test` → FAIL (module missing).
- [ ] Step 3: implement (`./x.ts` relative imports for the pure parts).
- [ ] Step 4: `npm test && npx tsc --noEmit && npx eslint src tests` → PASS. Commit `feat(overview): safe telemetry loader + outage-aware admin check`.

### Task 2: Command Center UI

**Files:** rewrite `src/app/admin/page.tsx`. Create the 5 components in `src/app/admin/overview/`. Update `SignedInAs` in `layout.tsx`.

**Decided:**
- Header: eyebrow "Retrieval console", gradient title "Command Center", subtitle "Growth Head Brain OS · live telemetry". Buttons `+ Add Knowledge` (primary → `/admin/knowledge`) and `Manage Integrations` (secondary → `/admin/settings`).
- KPI cards: mono numerals, a thin indexed/total gradient meter on Knowledge Base, red accent on the failed figure when > 0, stage chips on Rules / Persona.
- Stage strip: 4 connected nodes. `live` = green glow, `attention` = amber, `next` = violet outline, `planned` = muted.
- Ops grid: Integrations (existing `StatusBadge` with `off`) · Runtime (chips) · Activity feed (5 rows, `lg:col-span-2` on wide screens).
- Outage: `<OutageCard/>` with a "Retry" link to `/admin`.
- Skeleton fallback mirrors the grid.

- [ ] Step 1: build. Step 2: `npx tsc --noEmit && npx eslint src tests && npm test` → clean. Commit `feat(overview): Growth Head Brain OS command center`.

### Task 3: Verify

- [ ] Unauthenticated: `/admin` → 307 to `/login`.
- [ ] **User:** `/admin` shows 3 sources · 3 indexed · 10 vectors (paste 5 · txt 3 · voice 2) · 0 rules (2B next) · "Vaishnavi (default)" v1 · 4 guardrails · 0 live updates. 2A LIVE · 2B NEXT · Day 3 shows `@growth_head_ai · 3m / 1m`. Check at ~400 px width.
- [ ] Outage check: temporarily point the session client at an unreachable URL is **not** done on the user's setup. Covered by the unit test of `classifyAdmin` plus a dev-only manual check by stopping the network: the user's choice.
- [ ] README row for the overview. Commit `docs: command center`.
