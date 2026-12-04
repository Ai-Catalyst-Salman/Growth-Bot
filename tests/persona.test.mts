import { test } from "node:test";
import assert from "node:assert/strict";

const { personaSchema, compilePrompt, cleanMultiline } = await import("../src/lib/persona/schema.ts");
const { createUpdateSchema, patchUpdateSchema, expiryError, updateStatus, sortUpdates, HOUR_MS } = await import("../src/lib/updates/schema.ts");
const { looksLikeSecret } = await import("../src/lib/secrets.ts");
type LiveUpdate = import("../src/lib/updates/schema.ts").LiveUpdate;

const NOW = Date.parse("2026-12-04T10:00:00Z");
const iso = (ms: number) => new Date(ms).toISOString();

const persona = {
  version: 3,
  name: "Vaishnavi",
  role: "Growth Head's assistant",
  tone: "warm",
  language_style: "hinglish",
  system_prompt: "Tum Vaishnavi ho — short aur helpful jawab do.",
  guardrails: ["Guess mat karo.", "Kabhi bhi API keys share mat karo."],
  escalation_rule: "Pricing disputes → Growth Head ko tag karo.",
  fallback_message: "Main team se confirm karke batati hoon.",
};

const upd = (o: Partial<LiveUpdate>): LiveUpdate => ({
  id: "00000000-0000-4000-8000-000000000000",
  title: "t",
  body: "b",
  priority: "normal",
  is_active: true,
  starts_at: iso(NOW - HOUR_MS),
  expires_at: iso(NOW + HOUR_MS),
  created_at: iso(NOW - HOUR_MS),
  updated_at: iso(NOW - HOUR_MS),
  ...o,
});

// ---------------------------------------------------------------------------- persona validation

test("personaSchema accepts a valid persona and maps empty optionals to null", () => {
  const p = personaSchema.parse({ ...persona, role: "  ", escalation_rule: "" });
  assert.equal(p.role, null);
  assert.equal(p.escalation_rule, null);
  assert.equal(p.guardrails.length, 2);
});

test("personaSchema rejects unknown fields, bad style and over-long fields", () => {
  assert.throws(() => personaSchema.parse({ ...persona, is_active: false }));
  assert.throws(() => personaSchema.parse({ ...persona, updated_by: "x" }));
  assert.throws(() => personaSchema.parse({ ...persona, language_style: "hindi" }));
  assert.throws(() => personaSchema.parse({ ...persona, name: "x".repeat(61) }));
  assert.throws(() => personaSchema.parse({ ...persona, system_prompt: "too short" }));
  assert.throws(() => personaSchema.parse({ ...persona, version: 0 }));
});

test("personaSchema bounds the guardrail list: 1–20 items, 3–300 chars, unique, strings only", () => {
  assert.throws(() => personaSchema.parse({ ...persona, guardrails: [] }));
  assert.throws(() => personaSchema.parse({ ...persona, guardrails: Array.from({ length: 21 }, (_, i) => `Rule number ${i}`) }));
  assert.throws(() => personaSchema.parse({ ...persona, guardrails: ["ok"] }));
  assert.throws(() => personaSchema.parse({ ...persona, guardrails: ["x".repeat(301)] }));
  assert.throws(() => personaSchema.parse({ ...persona, guardrails: ["Same rule", "same  RULE"] }));
  assert.throws(() => personaSchema.parse({ ...persona, guardrails: [{ text: "nested" }] }));
});

test("personaSchema refuses secrets in any prompt field", () => {
  assert.ok(looksLikeSecret("key AIzaSyA1234567890abcdef"));
  assert.ok(looksLikeSecret("xoxb-123-456-abc"));
  assert.ok(!looksLikeSecret("Pricing ₹50,000 se shuru hota hai"));
  assert.throws(() => personaSchema.parse({ ...persona, system_prompt: "Use this key: gsk_abcdefghijklmnop for lookups" }), /API key/);
  assert.throws(() => personaSchema.parse({ ...persona, guardrails: ["token xoxb-1-2-abc"] }), /API key/);
});

test("cleanMultiline keeps line breaks but strips control chars and extra blank lines", () => {
  assert.equal(cleanMultiline("a\u0007b\r\n\r\n\r\n\r\n  c  "), "a b\n\nc");
});

// ---------------------------------------------------------------------------- compiled prompt

test("compilePrompt keeps guardrail order and includes only active, unexpired updates (high first)", () => {
  const p = personaSchema.parse(persona);
  const out = compilePrompt(p, [
    upd({ title: "Normal one", body: "n" }),
    upd({ title: "Urgent", body: "u", priority: "high" }),
    upd({ title: "Switched off", is_active: false }),
    upd({ title: "Already expired", expires_at: iso(NOW - 1) }),
    upd({ title: "Not started", starts_at: iso(NOW + HOUR_MS), expires_at: iso(NOW + 2 * HOUR_MS) }),
  ], NOW);
  assert.ok(out.indexOf("1. Guess mat karo.") < out.indexOf("2. Kabhi bhi"));
  assert.match(out, /Language: Hinglish/);
  assert.match(out, /# Escalation\nPricing disputes/);
  assert.ok(out.indexOf("[HIGH] Urgent") < out.indexOf("Normal one"));
  for (const hidden of ["Switched off", "Already expired", "Not started"]) assert.ok(!out.includes(hidden), hidden);
});

test("compilePrompt omits the live-updates section when none are active", () => {
  assert.ok(!compilePrompt(personaSchema.parse(persona), [], NOW).includes("# Live updates"));
});

// ---------------------------------------------------------------------------- live updates

test("expiryError enforces 1 hour – 30 days", () => {
  assert.equal(expiryError(iso(NOW + 2 * HOUR_MS), NOW), null);
  assert.equal(expiryError(iso(NOW + 30 * 24 * HOUR_MS), NOW), null);
  assert.match(expiryError(iso(NOW + 30 * 60_000), NOW) ?? "", /at least 1 hour/);
  assert.match(expiryError(iso(NOW + 31 * 24 * HOUR_MS), NOW) ?? "", /at most 30 days/);
  assert.match(expiryError("nope", NOW) ?? "", /valid date/);
});

test("createUpdateSchema validates fields and requires expiry", () => {
  const ok = { title: "Venue change", body: "Sangeet moved to Hall B", priority: "high", expires_at: iso(Date.now() + 2 * HOUR_MS) };
  assert.equal(createUpdateSchema.parse(ok).title, "Venue change");
  assert.throws(() => createUpdateSchema.parse({ ...ok, expires_at: undefined }));
  assert.throws(() => createUpdateSchema.parse({ ...ok, expires_at: iso(Date.now() - HOUR_MS) }), /at least 1 hour/);
  assert.throws(() => createUpdateSchema.parse({ ...ok, title: "x".repeat(121) }));
  assert.throws(() => createUpdateSchema.parse({ ...ok, body: "x".repeat(1001) }));
  assert.throws(() => createUpdateSchema.parse({ ...ok, priority: "urgent" }));
  assert.throws(() => createUpdateSchema.parse({ ...ok, is_active: true }));
  assert.throws(() => createUpdateSchema.parse({ ...ok, body: "call with key AIzaSyA1234567890abcdef" }), /API key/);
});

test("patchUpdateSchema: toggle needs a boolean; edit re-validates every field", () => {
  assert.deepEqual(patchUpdateSchema.parse({ action: "toggle", is_active: false }), { action: "toggle", is_active: false });
  assert.throws(() => patchUpdateSchema.parse({ action: "toggle", is_active: "yes" }));
  assert.throws(() => patchUpdateSchema.parse({ action: "toggle", is_active: true, title: "x" }));
  assert.throws(() => patchUpdateSchema.parse({ action: "edit", title: "t", body: "body", priority: "normal" }));
});

test("updateStatus + sortUpdates: active → scheduled → off → expired", () => {
  assert.equal(updateStatus(upd({}), NOW), "active");
  assert.equal(updateStatus(upd({ is_active: false }), NOW), "off");
  assert.equal(updateStatus(upd({ expires_at: iso(NOW) }), NOW), "expired");
  assert.equal(updateStatus(upd({ starts_at: iso(NOW + 1) }), NOW), "scheduled");
  assert.equal(updateStatus(upd({ expires_at: null }), NOW), "active"); // legacy row
  const sorted = sortUpdates(
    [upd({ title: "exp", expires_at: iso(NOW - 1) }), upd({ title: "off", is_active: false }), upd({ title: "n" }), upd({ title: "h", priority: "high" })],
    NOW,
  );
  assert.deepEqual(sorted.map((u) => u.title), ["h", "n", "off", "exp"]);
});
