import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const core = await import("../src/lib/platform-logs/core.ts");
const { createAdminRoute } = await import("../src/lib/api-core.ts");
const { safeStoredError } = await import("../src/lib/safe-error.ts");
const { slackEvent, ingestionEvent, integrationEvent, ruleEvent, liveUpdateEvent, personaEvent, mergeEvents, filterEvents, platformLogQuerySchema } = core;

const SECRETS = [
  "nvapi-abcdefghijklmnop1234",
  "gsk_abcdefghijklmnop1234",
  "sk-abcdefghijklmnopqrstu1234",
  "xoxb-1234-5678-abcdefghij",
  "xoxp-1234-5678-abcdefghij",
  "xoxe-1234-5678-abcdefghij",
  "xapp-1-A0123-abcdefghijklmnop",
  "sb_secret_abcdefghijklmnop1234",
  "Bearer abcdefghijklmnop.qrstuv",
];
const leaks = (e: unknown) => SECRETS.filter((s) => JSON.stringify(e).includes(s.replace(/^Bearer /, "")));

const slackRow = (over: Partial<Parameters<typeof slackEvent>[0]> = {}) => ({
  id: "s1",
  created_at: "2026-12-09T10:00:00Z",
  trigger: "mention",
  channel_id: "C123",
  user_message: "What is our refund policy?",
  bot_response: "Refunds within 7 days.",
  status: "responded",
  skip_reason: null,
  error: null,
  escalated: false,
  model_used: "groq/llama",
  latency_ms: 1530,
  ...over,
});
const rawRow = (over: Partial<Parameters<typeof ingestionEvent>[0]> = {}) => ({
  id: "r1",
  updated_at: "2026-12-09T09:00:00Z",
  source_type: "voice_note",
  source_tag: "meeting",
  title: "Standup notes",
  original_filename: "standup.m4a",
  status: "indexed",
  error: null,
  chunk_count: 4,
  ...over,
});

// ----------------------------------------------------------- formatting

test("slack row → event with where/how metadata", () => {
  const e = slackEvent(slackRow());
  assert.equal(e.id, "slack_logs:s1");
  assert.equal(e.source, "slack");
  assert.equal(e.status, "ok");
  assert.equal(e.where, "Slack bot · mention");
  assert.equal(e.action, "Bot answered");
  assert.deepEqual(e.meta, [["Channel", "C123"], ["Model", "groq/llama"], ["Latency", "1.5s"]]);
});

test("slack statuses map to ok/pending/skipped/error; DMs hide the channel", () => {
  assert.equal(slackEvent(slackRow({ status: "human_handled" })).status, "ok");
  assert.equal(slackEvent(slackRow({ status: "queued" })).status, "pending");
  const skipped = slackEvent(slackRow({ status: "skipped", skip_reason: "not a question" }));
  assert.equal(skipped.status, "skipped");
  assert.equal(skipped.detail, "Skipped: not a question");
  const dm = slackEvent(slackRow({ trigger: "dm" }));
  assert.equal(dm.where, "Slack bot · DM");
  assert.ok(!dm.meta.some(([k]) => k === "Channel"));
});

test("voice note ingestion is labelled as transcription; failures show a safe error", () => {
  const ok = ingestionEvent(rawRow());
  assert.equal(ok.where, "Ingestion · voice note transcription");
  assert.equal(ok.status, "ok");
  assert.deepEqual(ok.meta, [["Tag", "meeting"], ["Chunks", "4"]]);
  const failed = ingestionEvent(rawRow({ status: "failed", error: 'relation "document_chunks" does not exist' }));
  assert.equal(failed.status, "error");
  assert.equal(failed.detail, "Internal error — details are in the server log");
});

test("integration tests: LLM providers → llm, Slack → slack, untested → no event", () => {
  const base = { id: "i1", name: "Groq", provider: "groq", last_test_status: "ok", last_test_message: "12 models", last_tested_at: "2026-12-09T08:00:00Z" };
  assert.equal(integrationEvent(base)?.source, "llm");
  assert.equal(integrationEvent({ ...base, provider: "slack" })?.source, "slack");
  assert.equal(integrationEvent({ ...base, provider: "webhook" })?.source, "admin");
  assert.equal(integrationEvent({ ...base, last_tested_at: null }), null);
  assert.equal(integrationEvent({ ...base, last_test_status: "error", last_test_message: "401 Unauthorized" })?.status, "error");
});

test("rules, live updates and persona are admin events", () => {
  const r = ruleEvent({ id: "k1", title: "Refunds", status: "approved", slack_log_id: "s1", raw_input_id: null, reviewed_at: "2026-12-09T11:00:00Z", updated_at: "2026-12-09T10:00:00Z" });
  assert.equal(r.at, "2026-12-09T11:00:00Z");
  assert.equal(r.action, "Rule approved");
  assert.deepEqual(r.meta, [["Origin", "learned from Slack"]]);
  assert.equal(ruleEvent({ ...{ id: "k2", title: "x", slack_log_id: null, raw_input_id: null, reviewed_at: null, updated_at: "2026-12-09T10:00:00Z" }, status: "pending" }).status, "pending");
  const now = Date.parse("2026-12-09T12:00:00Z");
  const expired = liveUpdateEvent({ id: "u1", title: "Sale", is_active: true, expires_at: "2026-12-01T00:00:00Z", updated_at: "2026-11-30T00:00:00Z" }, now);
  assert.equal(expired.action, "Update expired");
  assert.equal(expired.status, "skipped");
  assert.equal(personaEvent({ id: "p1", name: "Vaishnavi", version: 3, is_active: true, updated_at: "2026-12-09T00:00:00Z" }).summary, "Vaishnavi v3");
});

// ----------------------------------------------------------- redaction

test("secrets in any stored field are redacted from every event", () => {
  const blob = SECRETS.join(" ");
  const events = [
    slackEvent(slackRow({ user_message: `my key ${blob}`, bot_response: blob, model_used: SECRETS[2] })),
    slackEvent(slackRow({ status: "error", error: `provider said ${blob}` })),
    slackEvent(slackRow({ status: "skipped", skip_reason: blob })),
    ingestionEvent(rawRow({ title: blob, status: "failed", error: `upload failed ${blob}` })),
    integrationEvent({ id: "i", name: blob, provider: "groq", last_test_status: "ok", last_test_message: blob, last_tested_at: "2026-12-09T00:00:00Z" }),
    integrationEvent({ id: "i", name: "x", provider: "groq", last_test_status: "error", last_test_message: blob, last_tested_at: "2026-12-09T00:00:00Z" }),
    ruleEvent({ id: "k", title: blob, status: "pending", slack_log_id: null, raw_input_id: null, reviewed_at: null, updated_at: "2026-12-09T00:00:00Z" }),
    liveUpdateEvent({ id: "u", title: blob, is_active: true, expires_at: null, updated_at: "2026-12-09T00:00:00Z" }),
    personaEvent({ id: "p", name: blob, version: 1, is_active: true, updated_at: "2026-12-09T00:00:00Z" }),
  ];
  for (const e of events) assert.deepEqual(leaks(e), [], JSON.stringify(e));
  assert.ok(JSON.stringify(events[0]).includes("[redacted]"));
});

test("safeStoredError hides DB internals and scrubs the rest", () => {
  assert.equal(safeStoredError(null), null);
  assert.equal(safeStoredError("duplicate key value violates unique constraint"), "Internal error — details are in the server log");
  assert.equal(safeStoredError("Groq rejected gsk_abcdefghijklmnop1234"), "Groq rejected [redacted]");
});

test("search can't be used to probe for a secret (it runs on redacted text)", () => {
  const events = [slackEvent(slackRow({ user_message: "token xoxb-1234-5678-abcdefghij" }))];
  assert.equal(filterEvents(events, { q: "xoxb-1234" }).length, 0);
  assert.equal(filterEvents(events, { q: "redacted" }).length, 1);
});

// ----------------------------------------------------------- merge + filter

test("merge sorts newest first, drops bad timestamps and nulls", () => {
  const a = slackEvent(slackRow({ id: "a", created_at: "2026-12-09T08:00:00Z" }));
  const b = ingestionEvent(rawRow({ id: "b", updated_at: "2026-12-09T09:00:00Z" }));
  const bad = slackEvent(slackRow({ id: "bad", created_at: "not a date" }));
  assert.deepEqual(mergeEvents([[a, bad], [b, null]]).map((e) => e.id), ["raw_inputs:b", "slack_logs:a"]);
});

test("filters by source, status and case-insensitive text", () => {
  const events = mergeEvents([
    [slackEvent(slackRow({ id: "a" })), slackEvent(slackRow({ id: "b", status: "error", error: "Groq timeout" }))],
    [ingestionEvent(rawRow({ id: "c" }))],
  ]);
  assert.deepEqual(filterEvents(events, { source: "ingestion" }).map((e) => e.id), ["raw_inputs:c"]);
  assert.deepEqual(filterEvents(events, { status: "error" }).map((e) => e.id), ["slack_logs:b"]);
  assert.deepEqual(filterEvents(events, { q: "GROQ TIMEOUT" }).map((e) => e.id), ["slack_logs:b"]);
  assert.deepEqual(filterEvents(events, { q: "transcription" }).map((e) => e.id), ["raw_inputs:c"]);
  assert.equal(filterEvents(events, {}).length, 3);
});

test("query schema rejects unknown values, extra keys and long searches", () => {
  assert.equal(platformLogQuerySchema.safeParse({ source: "slack", status: "error", q: " x " }).success, true);
  assert.equal(platformLogQuerySchema.safeParse({ source: "db" }).success, false);
  assert.equal(platformLogQuerySchema.safeParse({ status: "weird" }).success, false);
  assert.equal(platformLogQuerySchema.safeParse({ q: "x".repeat(101) }).success, false);
  assert.equal(platformLogQuerySchema.safeParse({ limit: 5 }).success, false);
});

// ----------------------------------------------------------- auth + wiring

test("/api/admin/platform-logs: no session → 401, cross-site → 403, handler never runs", async () => {
  let ran = false;
  const handler = async () => {
    ran = true;
    return new Response("events");
  };
  const ctx = { params: Promise.resolve({}) };
  const url = "http://localhost:3000/api/admin/platform-logs";
  const unauth = await createAdminRoute(async () => null)(handler)(new Request(url, { headers: { origin: "http://localhost:3000", host: "localhost:3000" } }), ctx);
  assert.equal(unauth.status, 401);
  const xsite = await createAdminRoute(async () => ({ id: "a", email: null }))(handler)(new Request(url, { headers: { origin: "https://evil.test", host: "localhost:3000" } }), ctx);
  assert.equal(xsite.status, 403);
  assert.equal(ran, false);
});

test("static: route uses adminRoute, page uses requireAdmin, nav links it, deps are server-only", () => {
  assert.match(readFileSync("src/app/api/admin/platform-logs/route.ts", "utf8"), /export const GET = adminRoute\(/);
  assert.match(readFileSync("src/app/admin/platform-logs/page.tsx", "utf8"), /await requireAdmin\(\)/);
  assert.match(readFileSync("src/app/admin/admin-nav.tsx", "utf8"), /href: "\/admin\/platform-logs", label: "Platform logs"/);
  assert.match(readFileSync("src/lib/platform-logs/deps.ts", "utf8"), /^import "server-only";/);
  assert.doesNotMatch(readFileSync("src/lib/platform-logs/deps.ts", "utf8"), /\.(insert|update|delete|upsert|rpc)\(/);
});
