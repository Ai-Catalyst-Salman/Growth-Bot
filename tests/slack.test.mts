import { test } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";

const slack = await import("../src/lib/slack/core.ts");
const logs = await import("../src/lib/logs/core.ts");
const { slackSettingsSchema } = await import("../src/lib/settings-schema.ts");
const { UserError } = await import("../src/lib/knowledge/pipeline.ts");
type SlackDeps = import("../src/lib/slack/core.ts").SlackDeps;
type Question = import("../src/lib/slack/core.ts").Question;
type LearnDeps = import("../src/lib/logs/core.ts").LearnDeps;

const SECRET = "8f742231b10e8888abcd99yyyzzz85a5";
const NOW = 1_765_000_000;
const sign = (body: string, ts: number, secret = SECRET) => `v0=${createHmac("sha256", secret).update(`v0:${ts}:${body}`).digest("hex")}`;
const settings = (over = {}) => slackSettingsSchema.parse({ growth_head_user_id: "UVAISH001", ...over });

// ---------------------------------------------------------------------------- signature

test("signature: valid ✓; wrong secret, tampered body, stale/future timestamp, missing or malformed headers ✗", () => {
  const body = '{"type":"event_callback"}';
  const ok = (o: Partial<Parameters<typeof slack.verifySlackSignature>[0]>) =>
    slack.verifySlackSignature({ secret: SECRET, timestamp: String(NOW), signature: sign(body, NOW), body, nowS: NOW, ...o });
  assert.equal(ok({}), true);
  assert.equal(ok({ signature: sign(body, NOW, "other-secret") }), false);
  assert.equal(ok({ body: body + " " }), false);
  assert.equal(ok({ nowS: NOW + 301 }), false);
  assert.equal(ok({ nowS: NOW - 301 }), false);
  assert.equal(ok({ timestamp: String(NOW - 400), signature: sign(body, NOW - 400) }), false);
  assert.equal(ok({ timestamp: null }), false);
  assert.equal(ok({ signature: null }), false);
  assert.equal(ok({ signature: "v0=xyz" }), false);
  assert.equal(ok({ timestamp: "12a" }), false);
  assert.equal(ok({ secret: "" }), false);
});

// ---------------------------------------------------------------------------- routing

const ev = (event: Record<string, unknown>, extra: Record<string, unknown> = {}) => ({
  type: "event_callback",
  event_id: "Ev01",
  authorizations: [{ user_id: "UBOT0001" }],
  event: { user: "UASKER01", channel: "C0CHAN01", ts: "1765000000.000100", text: "<@UBOT0001> london ki office price kya h ?", ...event },
  ...extra,
});

test("routing: url_verification echoes the challenge (only a short string)", () => {
  assert.deepEqual(slack.routeEvent({ type: "url_verification", challenge: "abc" }, settings()), { kind: "challenge", challenge: "abc" });
  assert.equal(slack.routeEvent({ type: "url_verification", challenge: { x: 1 } }, settings()).kind, "ignore");
});

test("routing: channel mention → question (mention stripped, replies in its thread); thread mention keeps the parent thread", () => {
  const a = slack.routeEvent(ev({ type: "app_mention" }), settings());
  assert.equal(a.kind, "question");
  const q = (a as { q: Question }).q;
  assert.equal(q.text, "london ki office price kya h ?");
  assert.equal(q.trigger, "mention");
  assert.equal(q.threadTs, "1765000000.000100");
  const t = slack.routeEvent(ev({ type: "app_mention", thread_ts: "1764999999.000001" }), settings()) as { q: Question };
  assert.equal(t.q.threadTs, "1764999999.000001");
});

test("routing: ignores bots, itself, edits/system subtypes, disallowed channels, disabled triggers, malformed ids", () => {
  const ignored = (e: Record<string, unknown>, s = settings()) => assert.equal(slack.routeEvent(ev(e), s).kind, "ignore", JSON.stringify(e));
  ignored({ type: "app_mention", bot_id: "B1" });
  ignored({ type: "message", channel_type: "im", channel: "D0DMCHAN", user: "UBOT0001" });
  ignored({ type: "message", channel_type: "im", channel: "D0DMCHAN", subtype: "message_changed" });
  ignored({ type: "app_mention" }, settings({ allowed_channel_ids: ["C0OTHER1"] }));
  ignored({ type: "app_mention" }, settings({ mention_enabled: false }));
  ignored({ type: "message", channel_type: "im", channel: "D0DMCHAN" }, settings({ dm_enabled: false }));
  ignored({ type: "app_mention", channel: "c-bad" });
  ignored({ type: "app_mention", ts: "not-a-ts" });
  ignored({ type: "reaction_added" });
  assert.equal(slack.routeEvent({ type: "event_callback", event: {} }, settings()).kind, "ignore"); // no event_id
  assert.equal(slack.routeEvent(null, settings()).kind, "ignore");
});

test("routing: DM → dm question", () => {
  const a = slack.routeEvent(ev({ type: "message", channel_type: "im", channel: "D0DMCHAN", text: "office price?" }), settings()) as { kind: string; q: Question };
  assert.equal(a.kind, "question");
  assert.equal(a.q.trigger, "dm");
  assert.equal(a.q.channelType, "im");
});

test("routing: Growth Head thread reply → human_reply; top-level, other users, or a bot mention are not overrides", () => {
  const reply = { type: "message", channel_type: "channel", user: "UVAISH001", thread_ts: "1765000000.000100", ts: "1765000050.000200", text: "₹45k per month" };
  assert.deepEqual(slack.routeEvent(ev(reply), settings()), { kind: "human_reply", channelId: "C0CHAN01", threadTs: "1765000000.000100", text: "₹45k per month" });
  assert.equal(slack.routeEvent(ev({ ...reply, thread_ts: undefined }), settings()).kind, "ignore");
  assert.equal(slack.routeEvent(ev({ ...reply, user: "UOTHER01" }), settings()).kind, "ignore");
  assert.equal(slack.routeEvent(ev({ ...reply, text: "<@UBOT0001> what about Delhi?" }), settings()).kind, "ignore");
  assert.equal(slack.routeEvent(ev(reply), settings({ growth_head_user_id: "" })).kind, "ignore");
});

// ---------------------------------------------------------------------------- output safety

test("toSlackText: escapes <!channel>, <@user> and links; scrubs secrets", () => {
  const out = slack.toSlackText("hi <!channel> <@U123ABC> <https://evil|click> & key AIzaSyA1234567890abcdefghijk");
  assert.ok(!out.includes("<") && !out.includes(">"));
  assert.match(out, /&lt;!channel&gt;/);
  assert.match(out, /&amp;/);
  assert.match(out, /\[redacted\]/);
  assert.doesNotMatch(out, /AIza/);
});

// ---------------------------------------------------------------------------- grace window

const Q: Question = {
  eventId: "Ev01",
  channelId: "C0CHAN01",
  channelType: "channel",
  userId: "UASKER01",
  text: "london ki office price kya h ?",
  messageTs: "1765000000.000100",
  threadTs: "1765000000.000100",
  trigger: "mention",
};

const RESULT = {
  answer: "London office ₹45k/month <!here>",
  citations: [{ ref: "C1", sourceTitle: "Office SOP", rawInputId: "s1", similarity: 0.8, snippet: "" }],
  matchedRulesCount: 0,
  usedFallback: false,
  modelUsed: "gemini-3.5-flash-lite",
  escalated: false,
  latencyMs: 900,
  debug: { rules: [], chunks: [] },
  guard: { injection: null, ungrounded: false, flaggedRefs: [] },
};

/** In-memory slack_logs with the same conditional-update semantics as deps.ts. */
function fakeDeps(over: Partial<SlackDeps> & { duringSleep?: (d: SlackDeps) => Promise<void> } = {}) {
  const rows = new Map<string, Record<string, unknown>>();
  const posts: { channel: string; thread: string | null; text: string }[] = [];
  let clock = 1_000_000;
  const d: SlackDeps = {
    async insertQueued(q, due) {
      if ([...rows.values()].some((r) => r.event_id === q.eventId)) return null;
      const id = `log${rows.size + 1}`;
      rows.set(id, { event_id: q.eventId, channel_id: q.channelId, thread_ts: q.threadTs, message_ts: q.messageTs, trigger: q.trigger, status: "queued", reply_due_at: due });
      return id;
    },
    async updateIfQueued(id, patch) {
      const r = rows.get(id)!;
      if (r.status !== "queued") return false;
      Object.assign(r, patch);
      return true;
    },
    async claimForPost(id) {
      const r = rows.get(id)!;
      if (r.status !== "queued") return null;
      r.status = "responded";
      return r.bot_response as string;
    },
    async update(id, patch) {
      Object.assign(rows.get(id)!, patch);
    },
    async markHumanHandled(channel, thread, text) {
      let n = 0;
      for (const r of rows.values()) {
        if (r.channel_id === channel && r.thread_ts === thread && r.trigger === "mention" && r.status === "queued") {
          Object.assign(r, { status: "human_handled", human_reply: text });
          n++;
        }
      }
      return n;
    },
    async listQueuedBefore() {
      return [...rows.entries()].filter(([, r]) => r.status === "queued").map(([id, r]) => ({ id, ...r }) as never);
    },
    getThreadMessages: async () => [],
    getRecentMessages: async () => [],
    answer: async () => RESULT,
    async post(channel, thread, text) {
      posts.push({ channel, thread, text });
      return "1765000200.000300";
    },
    getSettings: async () => settings(),
    allow: () => true,
    async sleep(ms) {
      clock += ms;
      await over.duringSleep?.(d);
    },
    now: () => clock,
    ...over,
  };
  return { d, rows, posts };
}

test("grace window: bot posts once, after the 3 m channel window, in the thread, escaped", async () => {
  const slept: number[] = [];
  const f = fakeDeps();
  const sleep = f.d.sleep;
  f.d.sleep = async (ms) => {
    slept.push(ms);
    await sleep(ms);
  };
  await slack.handleQuestion(f.d, Q);
  assert.deepEqual(slept, [180_000]);
  assert.equal(f.posts.length, 1);
  assert.equal(f.posts[0].thread, Q.threadTs);
  assert.match(f.posts[0].text, /&lt;!here&gt;/);
  assert.doesNotMatch(f.posts[0].text, /Sources|Office SOP/, "citations stay in the log, not the Slack reply");
  const row = f.rows.get("log1")!;
  assert.equal(row.status, "responded");
  assert.equal(row.posted_ts, "1765000200.000300");
  assert.deepEqual(row.citations, RESULT.citations);
});

test("grace window: Growth Head replies during the window → no bot post, logged human_handled", async () => {
  const f = fakeDeps({ duringSleep: async (d) => void (await slack.handleHumanReply(d, { kind: "human_reply", channelId: Q.channelId, threadTs: Q.threadTs, text: "₹45k per month" })) });
  await slack.handleQuestion(f.d, Q);
  assert.equal(f.posts.length, 0);
  assert.equal(f.rows.get("log1")!.status, "human_handled");
  assert.equal(f.rows.get("log1")!.human_reply, "₹45k per month");
});

test("grace window: Growth Head replies while the answer is still generating → answer is dropped, no post", async () => {
  const f = fakeDeps();
  f.d.answer = async () => {
    await f.d.markHumanHandled(Q.channelId, Q.threadTs, "done");
    return RESULT;
  };
  await slack.handleQuestion(f.d, Q);
  assert.equal(f.posts.length, 0);
  assert.equal(f.rows.get("log1")!.status, "human_handled");
  assert.equal(f.rows.get("log1")!.bot_response, undefined);
});

test("grace window: a reply after the bot posted changes nothing", async () => {
  const f = fakeDeps();
  await slack.handleQuestion(f.d, Q);
  assert.equal(await f.d.markHumanHandled(Q.channelId, Q.threadTs, "late"), 0);
  assert.equal(f.rows.get("log1")!.status, "responded");
});

test("DM: waits the 1 m DM window and replies inline (no thread)", async () => {
  const slept: number[] = [];
  const f = fakeDeps();
  f.d.sleep = async (ms) => void slept.push(ms);
  await slack.handleQuestion(f.d, { ...Q, channelId: "D0DMCHAN", channelType: "im", trigger: "dm" });
  assert.deepEqual(slept, [60_000]);
  assert.equal(f.posts[0].thread, null);
});

test("duplicate delivery → answered once", async () => {
  let answers = 0;
  const f = fakeDeps({ answer: async () => (answers++, RESULT) });
  await slack.handleQuestion(f.d, Q);
  await slack.handleQuestion(f.d, Q);
  assert.equal(answers, 1);
  assert.equal(f.posts.length, 1);
});

test("rate-limited or invalid questions are skipped without calling the model", async () => {
  let answers = 0;
  const limited = fakeDeps({ allow: () => false, answer: async () => (answers++, RESULT) });
  await slack.handleQuestion(limited.d, Q);
  assert.equal(limited.rows.get("log1")!.skip_reason, "rate_limited");
  const tiny = fakeDeps({ answer: async () => (answers++, RESULT) });
  await slack.handleQuestion(tiny.d, { ...Q, text: "hi" });
  assert.equal(tiny.rows.get("log1")!.skip_reason, "invalid_question");
  assert.equal(answers, 0);
  assert.equal(limited.posts.length + tiny.posts.length, 0);
});

test("failures are logged as error with secrets scrubbed, never thrown", async () => {
  const f = fakeDeps({ answer: async () => Promise.reject(new Error("boom gsk_abcdefghijklmnopqrstuv")) });
  await slack.handleQuestion(f.d, Q);
  const row = f.rows.get("log1")!;
  assert.equal(row.status, "error");
  assert.doesNotMatch(String(row.error), /gsk_/);
  assert.equal(f.posts.length, 0);
});

// ---------------------------------------------------------------------------- restart recovery

test("recovery: drafted reply is posted once at its due time; undrafted one is marked interrupted; human-handled is left alone", async () => {
  const f = fakeDeps();
  const iso = (ms: number) => new Date(ms).toISOString();
  f.rows.set("a", { channel_id: "C0CHAN01", thread_ts: "1.1", message_ts: "1.1", trigger: "mention", status: "queued", bot_response: "drafted", reply_due_at: iso(f.d.now() + 90_000) });
  f.rows.set("b", { channel_id: "C0CHAN01", thread_ts: "2.2", message_ts: "2.2", trigger: "mention", status: "queued", bot_response: null, reply_due_at: iso(f.d.now()) });
  f.rows.set("c", { channel_id: "D0DMCHAN", thread_ts: "3.3", message_ts: "3.3", trigger: "dm", status: "queued", bot_response: "overdue dm", reply_due_at: iso(f.d.now() - 60_000) });
  f.rows.set("d", { channel_id: "C0CHAN01", thread_ts: "4.4", message_ts: "4.4", trigger: "mention", status: "human_handled", bot_response: "x", reply_due_at: iso(0) });
  const slept: number[] = [];
  const sleep = f.d.sleep;
  f.d.sleep = async (ms) => {
    slept.push(ms);
    await sleep(ms);
  };

  await slack.recoverQueued(f.d, f.d.now());
  assert.deepEqual(slept, [90_000]); // overdue DM posts immediately
  assert.deepEqual(
    f.posts.map((p) => [p.channel, p.thread, p.text]).sort(),
    [
      ["C0CHAN01", "1.1", "drafted"],
      ["D0DMCHAN", null, "overdue dm"],
    ],
  );
  assert.equal(f.rows.get("a")!.status, "responded");
  assert.equal(f.rows.get("b")!.status, "error");
  assert.equal(f.rows.get("b")!.error, slack.INTERRUPTED);
  assert.equal(f.rows.get("d")!.status, "human_handled");

  await slack.recoverQueued(f.d, f.d.now()); // a second boot does nothing
  assert.equal(f.posts.length, 2);
});

test("recovery: Growth Head replying during the resumed wait still cancels the post", async () => {
  const f = fakeDeps({ duringSleep: (d) => d.markHumanHandled("C0CHAN01", "1.1", "mine").then(() => {}) });
  f.rows.set("a", { channel_id: "C0CHAN01", thread_ts: "1.1", message_ts: "1.1", trigger: "mention", status: "queued", bot_response: "drafted", reply_due_at: new Date(f.d.now() + 30_000).toISOString() });
  await slack.recoverQueued(f.d, f.d.now());
  assert.equal(f.posts.length, 0);
  assert.equal(f.rows.get("a")!.status, "human_handled");
});

test("recovery: a failing database read is logged, never thrown", async () => {
  const f = fakeDeps({ listQueuedBefore: async () => Promise.reject(new Error("db down")) });
  await slack.recoverQueued(f.d, f.d.now());
  assert.equal(f.posts.length, 0);
});

// ---------------------------------------------------------------------------- learn

const LOG = { user_message: "london ki office price kya h ?", bot_response: null, human_reply: "London office ka rent 45k per month hai, advance 2 months", learned_rule_id: null };

function learnDeps(over: Partial<LearnDeps> = {}, store: { inserted: unknown[]; learned: string[] } = { inserted: [], learned: [] }): LearnDeps {
  return {
    getLog: async () => LOG,
    generate: async () =>
      JSON.stringify({
        rules: [
          { title: "London office rent", rule_text: "London office rent is 45k per month with 2 months advance", category: "pricing", evidence: "rent 45k per month hai, advance 2 months" },
          { title: "Made up", rule_text: "Delhi office is free for everyone", category: "pricing", evidence: "Delhi office is free" },
        ],
      }),
    async insertPendingRules(_id, rules) {
      store.inserted.push(...rules);
      return rules.map((_, i) => `r${i}`);
    },
    async markLearned(_id, ruleId) {
      store.learned.push(ruleId);
      return true;
    },
    ...over,
  };
}

test("learnWindow: prefers the Growth Head reply; falls back to the (unescaped) bot answer; null without a reply", () => {
  assert.match(logs.learnWindow(LOG)!, /Answer \(Growth Head\): London office/);
  assert.match(logs.learnWindow({ ...LOG, human_reply: null, bot_response: "a &lt;b&gt; &amp; c" })!, /Answer \(assistant\): a <b> & c/);
  assert.equal(logs.learnWindow({ ...LOG, human_reply: null }), null);
});

test("learn: only evidence-grounded rules are inserted (as pending), then the log is marked learned", async () => {
  const store = { inserted: [] as { rule_text: string }[], learned: [] as string[] };
  assert.equal(await logs.learnFromLog(learnDeps({}, store as never), "log1", "admin1"), 1);
  assert.equal(store.inserted.length, 1);
  assert.match(store.inserted[0].rule_text, /45k per month/);
  assert.deepEqual(store.learned, ["r0"]);
});

test("learn: already learned, no reply, nothing grounded, or all duplicates → friendly UserError", async () => {
  await assert.rejects(logs.learnFromLog(learnDeps({ getLog: async () => ({ ...LOG, learned_rule_id: "r9" }) }), "l", "a"), UserError);
  await assert.rejects(logs.learnFromLog(learnDeps({ getLog: async () => null }), "l", "a"), /not found/);
  await assert.rejects(logs.learnFromLog(learnDeps({ getLog: async () => ({ ...LOG, human_reply: null }) }), "l", "a"), /no reply/);
  await assert.rejects(logs.learnFromLog(learnDeps({ generate: async () => '{"rules":[]}' }), "l", "a"), /No clear/);
  await assert.rejects(logs.learnFromLog(learnDeps({ insertPendingRules: async () => [] }), "l", "a"), /already exist/);
});

// ---------------------------------------------------------------------------- guardrails (redaction + trace)

test("guardrails: asker's message is stored PII-redacted, but the model still gets the original question", async () => {
  const stored: string[] = [];
  let asked = "";
  const f = fakeDeps({ answer: async (question) => ((asked = question), RESULT) });
  const insert = f.d.insertQueued;
  f.d.insertQueued = async (q, due) => (stored.push(q.text), insert(q, due));
  await slack.handleQuestion(f.d, { ...Q, text: "mera number +91 98765 43210 hai, mail a.b@example.com — rate?" });
  assert.equal(stored.length, 1);
  assert.ok(!stored[0].includes("98765 43210") && !stored[0].includes("a.b@example.com"));
  assert.match(asked, /98765 43210/);
});

test("thread replies: earlier thread messages reach answer() as history; formatReply output unchanged", async () => {
  let got: unknown;
  const f = fakeDeps({
    getThreadMessages: async () => [
      { ts: "1765000000.000100", user: "UASKER01", text: "advance kitna?" },
      { ts: "1765000000.000200", bot_id: "B1", text: "30% advance, 7 din mein." },
    ],
    answer: async (_q, history) => ((got = history), RESULT),
  });
  await slack.handleQuestion(f.d, { ...Q, eventId: "EvT", messageTs: "1765000000.000300", text: "What if the vendor cancels?" });
  assert.deepEqual(got, [
    { role: "user", text: "advance kitna?" },
    { role: "assistant", text: "30% advance, 7 din mein." },
  ]);
  assert.equal(f.posts[0].text, slack.formatReply(RESULT));
});

// ---------------------------------------------------------------------------- channel vs DM behaviour (route → answer → post)

const routeQ = (event: Record<string, unknown>) => {
  const a = slack.routeEvent(ev(event), settings());
  assert.equal(a.kind, "question", JSON.stringify(event));
  return (a as { q: Question }).q;
};

test("channel app_mention → reply posted in the thread (thread_ts = event.ts), no DM history lookup", async () => {
  let recent = 0;
  const f = fakeDeps({ getRecentMessages: async () => (recent++, []) });
  await slack.handleQuestion(f.d, routeQ({ type: "app_mention" }));
  assert.equal(f.posts.length, 1);
  assert.equal(f.posts[0].thread, "1765000000.000100");
  assert.equal(recent, 0);
});

test("message.channels / message.groups without a mention → ignored (no channel spam)", () => {
  for (const e of [
    { type: "message", channel_type: "channel", channel: "C0CHAN01", text: "lunch kab hai?" },
    { type: "message", channel_type: "group", channel: "G0PRIV01", text: "anyone free?" },
    { type: "message", channel_type: "channel", channel: "C0CHAN01", thread_ts: "1764999999.000001", text: "thread chatter" },
    // With a mention it arrives again as app_mention; the plain message copy must not double-answer.
    { type: "message", channel_type: "channel", channel: "C0CHAN01", text: "<@UBOT0001> price?" },
  ]) assert.equal(slack.routeEvent(ev(e), settings()).kind, "ignore", JSON.stringify(e));
});

test("message.im (no thread_ts) → reply posted directly in the DM (no thread_ts), with recent DM history", async () => {
  const fetched: [string, number][] = [];
  let threadReads = 0;
  let got: unknown;
  const f = fakeDeps({
    getRecentMessages: async (channel, limit) => {
      fetched.push([channel, limit]);
      // conversations.history is newest first, and includes the current message.
      return [
        { ts: "1765000000.000100", user: "UASKER01", text: "And for Delhi?" },
        { ts: "1764999990.000200", bot_id: "B1", text: "London office ₹45k/month." },
        { ts: "1764999980.000100", user: "UASKER01", text: "london office price?" },
      ];
    },
    getThreadMessages: async () => (threadReads++, []),
    answer: async (_q, history) => ((got = history), RESULT),
  });
  await slack.handleQuestion(f.d, routeQ({ type: "message", channel_type: "im", channel: "D0DMCHAN", text: "And for Delhi?" }));
  assert.deepEqual(fetched, [["D0DMCHAN", 7]]);
  assert.equal(threadReads, 0);
  assert.deepEqual(got, [
    { role: "user", text: "london office price?" },
    { role: "assistant", text: "London office ₹45k/month." },
  ]);
  assert.equal(f.posts.length, 1);
  assert.equal(f.posts[0].thread, null, "posted inline, not in a thread");
});

test("message.im inside a thread → stays in that thread and reads the thread's replies", async () => {
  let recent = 0;
  let threadOf = "";
  const f = fakeDeps({ getRecentMessages: async () => (recent++, []), getThreadMessages: async (_c, ts) => ((threadOf = ts), []) });
  await slack.handleQuestion(f.d, routeQ({ type: "message", channel_type: "im", channel: "D0DMCHAN", thread_ts: "1764999999.000001", text: "aur?" }));
  assert.equal(f.posts[0].thread, "1764999999.000001");
  assert.equal(threadOf, "1764999999.000001");
  assert.equal(recent, 0);
});

test("DM history failure (conversations.history error) → still answers, without history", async () => {
  let got: unknown = "unset";
  const f = fakeDeps({ getRecentMessages: async () => Promise.reject(new Error("missing_scope")), answer: async (_q, h) => ((got = h), RESULT) });
  await slack.handleQuestion(f.d, routeQ({ type: "message", channel_type: "im", channel: "D0DMCHAN", text: "office price?" }));
  assert.deepEqual(got, []);
  assert.equal(f.posts.length, 1);
});

test("bot / self DM messages → ignored (no reply loop)", () => {
  const dm = { type: "message", channel_type: "im", channel: "D0DMCHAN", text: "London office ₹45k/month." };
  for (const e of [{ ...dm, bot_id: "B1" }, { ...dm, user: "UBOT0001" }, { ...dm, subtype: "bot_message" }, { ...dm, subtype: "message_changed" }])
    assert.equal(slack.routeEvent(ev(e), settings()).kind, "ignore", JSON.stringify(e));
});

test("guardrails: the guard trace is recorded on the log row", async () => {
  const guard = { injection: "question" as const, ungrounded: false, flaggedRefs: [] };
  const f = fakeDeps({ answer: async () => ({ ...RESULT, escalated: true, guard }) });
  await slack.handleQuestion(f.d, Q);
  assert.deepEqual(f.rows.get("log1")!.metadata, { guard });
});

test("guardrails: Slack reply redacts card/PAN but keeps the business phone; Growth Head reply loses IDs", async () => {
  const f = fakeDeps({ answer: async () => ({ ...RESULT, answer: "Card 4111 1111 1111 1111, PAN ABCPE1234F, call +91 98765 43210" }) });
  await slack.handleQuestion(f.d, Q);
  assert.ok(!f.posts[0].text.includes("4111 1111 1111 1111") && !f.posts[0].text.includes("ABCPE1234F"));
  assert.match(f.posts[0].text, /\+91 98765 43210/);

  const h = fakeDeps({ duringSleep: async (d) => void (await slack.handleHumanReply(d, { kind: "human_reply", channelId: Q.channelId, threadTs: Q.threadTs, text: "PAN ABCPE1234F, call +91 98765 43210" })) });
  await slack.handleQuestion(h.d, Q);
  const reply = h.rows.get("log1")!.human_reply as string;
  assert.ok(!reply.includes("ABCPE1234F"));
  assert.match(reply, /98765 43210/);
});
