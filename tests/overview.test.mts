import { test } from "node:test";
import assert from "node:assert/strict";

const { countOf, assemble, stages, compact, pct, attention, toPulse } = await import("../src/lib/overview-core.ts");
const { classifyAdmin, ServiceUnavailableError } = await import("../src/lib/auth-errors.ts");

const ok = <T,>(value: T): PromiseSettledResult<T> => ({ status: "fulfilled", value });
const bad: PromiseSettledResult<never> = { status: "rejected", reason: new Error("network down") };
const n = (count: number) => ok({ count, error: null });

const runtime = {
  llm: { provider: "gemini", model: "gemini-2.5-flash", fallback_provider: "groq", fallback_model: "llama-3.3-70b-versatile", temperature: 0.4, max_output_tokens: 1024 },
  embedding: { provider: "gemini", model: "gemini-embedding-001", dimensions: 768 },
  slack: { allowed_channel_ids: [], dm_enabled: true, mention_enabled: true, grace_window_channel_minutes: 3, grace_window_dm_minutes: 1, log_channel_id: "" },
} as const;

const integrations = [
  { slug: "gemini", enabled: true, last_test_status: "ok", last_test_details: {} },
  { slug: "groq", enabled: true, last_test_status: "ok", last_test_details: {} },
  { slug: "slack", enabled: true, last_test_status: "ok", last_test_details: { bot_user: "growth_head_ai" } },
];

const slackRow = (over: Record<string, unknown> = {}) => ({
  id: "s1",
  created_at: "2026-12-08T10:00:00Z",
  trigger: "mention",
  user_message: "<@U0BOT> venue kab confirm hoga?",
  status: "responded",
  escalated: false,
  ...over,
});

function allOk() {
  return {
    kbTotal: n(3),
    kbIndexed: n(3),
    kbInFlight: n(0),
    kbFailed: n(0),
    vecTotal: n(10),
    vecManual: n(5),
    vecText: n(3),
    vecVoice: n(2),
    rulesApproved: n(4),
    rulesPending: n(2),
    live: n(0),
    slackLogs: n(0),
    persona: ok({ data: { name: "Vaishnavi (default)", version: 1, guardrails: ["a", "b", "c", "d"] }, error: null }),
    recent: ok({ data: [{ id: "1", title: "t", source_type: "manual", status: "indexed", chunk_count: 5, created_at: "2026-12-02T10:00:00Z" }], error: null }),
    slackRecent: ok({ data: [slackRow()], error: null }),
  };
}

const ctx = { integrations: integrations as never, runtime: runtime as never };

test("countOf null count → unavailable", () => {
  assert.equal(countOf({ count: null, error: null }), null);
});

test("countOf error → unavailable; number → number", () => {
  assert.equal(countOf({ count: 5, error: { code: "42P01" } }), null);
  assert.equal(countOf({ count: 7, error: null }), 7);
});

test("assemble maps every live number from real query results", () => {
  const o = assemble((allOk()) as never, ctx);
  assert.deepEqual(o.kb, { total: 3, indexed: 3, inFlight: 0, failed: 0 });
  assert.deepEqual(o.vectors, { total: 10, byType: { manual: 5, text_file: 3, voice_note: 2 }, model: "gemini-embedding-001", dims: 768 });
  assert.deepEqual(o.persona, { name: "Vaishnavi (default)", version: 1, guardrails: 4, liveUpdates: 0 });
  assert.deepEqual(o.slack, { handle: "@growth_head_ai", channelMin: 3, dmMin: 1, dm: true, mention: true });
  assert.equal(o.recent.length, 1);
  assert.deepEqual(o.rules, { approved: 4, pending: 2 });
});

test("snapshot survives a rejected query", () => {
  const o = assemble(({ ...allOk(), kbFailed: bad, vecVoice: bad, recent: bad }) as never, ctx);
  assert.equal(o.kb.failed, null);
  assert.equal(o.kb.total, 3);
  assert.equal(o.vectors.byType.voice_note, null);
  assert.deepEqual(o.recent, []);
});

test("rule counts show unavailable; live updates and persona fall back to 0 / null", () => {
  const o = assemble(({ ...allOk(), rulesPending: bad, live: ok({ count: null, error: null }), persona: ok({ data: null, error: null }) }) as never, ctx);
  assert.deepEqual(o.rules, { approved: 4, pending: null });
  assert.equal(o.persona.liveUpdates, 0);
  assert.deepEqual(o.persona, { name: null, version: null, guardrails: 0, liveUpdates: 0 });
});

test("stages: 2A live / attention (gemini off) / attention (failed); 2B live; 2C live; 3B live / attention (slack off), shows handle + grace as tech subtext", () => {
  const base = { geminiOn: true, indexed: 3, failed: 0, pendingRules: 0, slackHandle: "@growth_head_ai", slackOn: true, slackLogs: 0, channelMin: 3, dmMin: 1 };
  const s = stages(base);
  assert.deepEqual(
    s.map((x) => [x.id, x.state]),
    [
      ["2A", "live"],
      ["2B", "live"],
      ["2C", "live"],
      ["3B", "live"],
    ],
  );
  assert.deepEqual(
    s.map((x) => x.title),
    ["Knowledge Ingestion", "Rule Approval", "Persona & Guardrails", "Slack Live Bot"],
  );
  assert.equal(s[0].tech, null, "no engineering jargon (768d) in the status strip");
  assert.equal(s[3].tech, "@growth_head_ai · waits 3m in channels / 1m in DMs");
  assert.match(stages({ ...base, geminiOn: false })[0].detail ?? "", /Gemini is switched off/);
  assert.equal(stages({ ...base, failed: 2 })[0].state, "attention");
  assert.match(stages({ ...base, failed: 2 })[0].detail ?? "", /2 sources failed/);
  assert.equal(stages({ ...base, indexed: 0 })[0].state, "attention");
  assert.equal(stages({ ...base, slackHandle: null })[3].tech, "waits 3m in channels / 1m in DMs");
  assert.match(stages({ ...base, pendingRules: 3 })[1].detail ?? "", /3 rules waiting for review/);
  assert.equal(stages({ ...base, pendingRules: 1 })[1].detail, "1 rule waiting for review");
  assert.equal(stages({ ...base, slackOn: false })[3].state, "attention");
  assert.match(stages({ ...base, slackOn: false })[3].detail ?? "", /Slack integration is switched off/);
  assert.equal(stages({ ...base, slackLogs: 12 })[3].detail, "12 conversations logged");
});

const integ = (enabled: boolean, last_test_status = "ok") => ({ enabled, last_test_status }) as never;

test("attention: all clear → no items", () => {
  assert.deepEqual(attention({ failed: 0, pendingRules: 0, gemini: integ(true), slack: integ(true) }), []);
  assert.deepEqual(attention({ failed: null, pendingRules: null, gemini: integ(true), slack: integ(true) }), [], "unknown counts don't raise alarms");
});

test("attention: pending rules → 'N rules waiting for approval' with a Review now CTA", () => {
  const [a] = attention({ failed: 0, pendingRules: 9, gemini: integ(true), slack: integ(true) });
  assert.deepEqual(a, { id: "rules", tone: "warn", text: "9 rules waiting for approval", cta: "Review now", href: "/admin/knowledge" });
  assert.equal(attention({ failed: 0, pendingRules: 1, gemini: integ(true), slack: integ(true) })[0].text, "1 rule waiting for approval");
});

test("attention: errors first (Gemini off/failed, failed sources), then Slack, then rules", () => {
  const items = attention({ failed: 2, pendingRules: 3, gemini: integ(false), slack: integ(true, "error") });
  assert.deepEqual(
    items.map((i) => [i.id, i.tone]),
    [
      ["gemini", "error"],
      ["failed", "error"],
      ["slack", "warn"],
      ["rules", "warn"],
    ],
  );
  assert.match(items[0].text, /Gemini is switched off/);
  assert.equal(items[1].text, "2 knowledge sources failed to index");
  assert.match(items[2].text, /Slack bot failed its last connection test/);
  assert.match(attention({ failed: 0, pendingRules: 0, gemini: integ(true, "error"), slack: integ(true) })[0].text, /Gemini failed its last connection test/);
  assert.equal(attention({ failed: 0, pendingRules: 0, gemini: undefined, slack: undefined }).length, 2, "missing integrations count as disconnected");
  for (const i of items) assert.match(i.href, /^\/admin\//);
});

test("toPulse: DM/channel badge, Slack markup → readable preview, status mapping, no error text", () => {
  const p = toPulse(slackRow() as never);
  assert.deepEqual(p, { id: "s1", created_at: "2026-12-08T10:00:00Z", where: "Channel", preview: "@… venue kab confirm hoga?", status: "replied" });
  assert.equal(toPulse(slackRow({ trigger: "dm" }) as never).where, "DM");
  assert.equal(toPulse(slackRow({ escalated: true }) as never).status, "escalated", "escalation wins over the raw status");
  assert.equal(toPulse(slackRow({ status: "skipped" }) as never).status, "skipped");
  assert.equal(toPulse(slackRow({ status: "queued" }) as never).status, "waiting");
  assert.equal(toPulse(slackRow({ status: "human_handled" }) as never).status, "human");
  assert.equal(toPulse(slackRow({ status: "error", error: "PGRST116 key=gsk_SECRET" }) as never).status, "failed");
  assert.ok(!JSON.stringify(toPulse(slackRow({ status: "error", error: "PGRST116 key=gsk_SECRET" }) as never)).includes("SECRET"));
  assert.equal(toPulse(slackRow({ user_message: "<#C123|general> see <https://x.test|deck> &amp; notes" }) as never).preview, "#general see deck & notes");
  assert.equal(toPulse(slackRow({ user_message: null }) as never).preview, "(no text)");
  const long = toPulse(slackRow({ user_message: "a ".repeat(200) }) as never).preview;
  assert.ok(long.length <= 90 && long.endsWith("…"));
});

test("assemble: slackRecent + attention are wired; a failed Slack query → empty list, not a crash", () => {
  const o = assemble(allOk() as never, ctx);
  assert.equal(o.slackRecent.length, 1);
  assert.equal(o.slackRecent[0].status, "replied");
  assert.deepEqual(o.attention.map((a) => a.id), ["rules"], "2 pending rules from allOk()");
  assert.deepEqual(assemble({ ...allOk(), slackRecent: bad } as never, ctx).slackRecent, []);
});

test("compact: null→— · 950 · 10.2k · 1.2M", () => {
  assert.equal(compact(null), "—");
  assert.equal(compact(0), "0");
  assert.equal(compact(950), "950");
  assert.equal(compact(10_240), "10.2k");
  assert.equal(compact(1_234_567), "1.2M");
});

test("indexed meter with 0 total", () => {
  assert.equal(pct(0, 0), 0);
  assert.equal(pct(null, 3), 0);
  assert.equal(pct(3, 3), 100);
  assert.equal(pct(1, 3), 33);
});

test('classifyAdmin maps ServiceUnavailableError → "unavailable", null → null, user → user, other errors rethrow', async () => {
  assert.equal(
    await classifyAdmin(async () => {
      throw new ServiceUnavailableError();
    }),
    "unavailable",
  );
  assert.equal(await classifyAdmin(async () => null), null);
  assert.deepEqual(await classifyAdmin(async () => ({ id: "u" })), { id: "u" });
  await assert.rejects(
    classifyAdmin(async () => {
      throw new Error("boom");
    }),
    /boom/,
  );
});

test("isOutageError: network-shaped failures ✓, setup/code errors ✗", async () => {
  const { isOutageError } = await import("../src/lib/auth-errors.ts");
  assert.equal(isOutageError(new ServiceUnavailableError()), true);
  assert.equal(isOutageError(new TypeError("fetch failed")), true);
  assert.equal(isOutageError(new Error("config_version read failed: TypeError: fetch failed")), true);
  const timeout = new Error("The operation was aborted due to timeout");
  timeout.name = "TimeoutError";
  assert.equal(isOutageError(timeout), true);
  assert.equal(isOutageError(new Error("system_settings read failed: connect ECONNREFUSED 1.2.3.4:443")), true);
  assert.equal(isOutageError(new Error("Tables not found. Run supabase/schema.sql in the Supabase SQL Editor.")), false);
  assert.equal(isOutageError(new Error("Database permission denied for the server key. Run the 'grant ... to service_role' block")), false);
  assert.equal(isOutageError(new TypeError("Cannot read properties of undefined (reading 'slack')")), false);
  assert.equal(isOutageError("weird"), false);
});
