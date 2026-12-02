import { test } from "node:test";
import assert from "node:assert/strict";
import { z } from "zod";

const { isSameOrigin, createAdminRoute, redactSecrets, json } = await import("../src/lib/api-core.ts");
const { UserError, canReprocess } = await import("../src/lib/knowledge/pipeline.ts");
const { ServiceUnavailableError, isTransientAuthError } = await import("../src/lib/auth-errors.ts");

const ADMIN = { id: "u1", email: "a@example.com" };
const ctx = { params: Promise.resolve({ id: "x" }) };

function req(headers: Record<string, string>, method = "POST") {
  return new Request("http://localhost:3000/api/admin/knowledge/text", { method, headers });
}

test("isSameOrigin: same host ✓, other host ✗", () => {
  assert.equal(isSameOrigin(req({ origin: "http://localhost:3000", host: "localhost:3000" })), true);
  assert.equal(isSameOrigin(req({ origin: "https://evil.example", host: "localhost:3000" })), false);
  assert.equal(isSameOrigin(req({ origin: "null", host: "localhost:3000" })), false);
});

test("isSameOrigin: honours X-Forwarded-Host behind a proxy", () => {
  assert.equal(isSameOrigin(req({ origin: "https://brain.example.com", host: "internal:3000", "x-forwarded-host": "brain.example.com" })), true);
});

test("isSameOrigin: missing Origin falls back to Sec-Fetch-Site", () => {
  assert.equal(isSameOrigin(req({ host: "localhost:3000", "sec-fetch-site": "same-origin" })), true);
  assert.equal(isSameOrigin(req({ host: "localhost:3000", "sec-fetch-site": "cross-site" })), false);
  assert.equal(isSameOrigin(req({ host: "localhost:3000" })), false);
});

const same = { origin: "http://localhost:3000", host: "localhost:3000" };

async function body(res: Response) {
  return { status: res.status, json: await res.json(), cache: res.headers.get("cache-control") };
}

test("adminRoute: cross-site → 403 and handler never runs", async () => {
  let ran = false;
  const route = createAdminRoute(async () => ADMIN)(async () => {
    ran = true;
    return json({ ok: true });
  });
  const r = await body(await route(req({ origin: "https://evil.example", host: "localhost:3000" }), ctx));
  assert.deepEqual(r.json, { ok: false, error: "Cross-site request blocked" });
  assert.equal(r.status, 403);
  assert.equal(ran, false);
});

test("adminRoute: not an admin → 401", async () => {
  const route = createAdminRoute(async () => null)(async () => json({ ok: true }));
  const r = await body(await route(req(same), ctx));
  assert.equal(r.status, 401);
  assert.deepEqual(r.json, { ok: false, error: "Not authorized" });
});

test("adminRoute: passes admin and awaited params to the handler", async () => {
  const route = createAdminRoute(async () => ADMIN)(async (_req, { admin, params }) => json({ ok: true, data: { admin: admin.id, id: params.id } }));
  const r = await body(await route(req(same), ctx));
  assert.equal(r.status, 200);
  assert.deepEqual(r.json, { ok: true, data: { admin: "u1", id: "x" } });
  assert.equal(r.cache, "no-store");
});

test("adminRoute: UserError → 400 with its message", async () => {
  const route = createAdminRoute(async () => ADMIN)(async () => {
    throw new UserError("Already in your knowledge base as “A”");
  });
  const r = await body(await route(req(same), ctx));
  assert.equal(r.status, 400);
  assert.deepEqual(r.json, { ok: false, error: "Already in your knowledge base as “A”" });
});

test("adminRoute: ZodError → 400 with the first issue", async () => {
  const route = createAdminRoute(async () => ADMIN)(async () => {
    z.object({ title: z.string().min(1, "Title is required") }).parse({ title: "" });
    return json({ ok: true });
  });
  const r = await body(await route(req(same), ctx));
  assert.equal(r.status, 400);
  assert.match(r.json.error, /Title is required/);
});

test("adminRoute: unexpected error → 500 generic, message never leaked", async () => {
  const route = createAdminRoute(async () => ADMIN)(async () => {
    throw new Error("connect ECONNREFUSED postgres://user:hunter2@db/x");
  });
  const r = await body(await route(req(same), ctx));
  assert.equal(r.status, 500);
  assert.deepEqual(r.json, { ok: false, error: "Internal error" });
});

test("adminRoute: getAdmin throwing → 500, not a crash", async () => {
  const route = createAdminRoute(async () => {
    throw new Error("auth down");
  })(async () => json({ ok: true }));
  const r = await body(await route(req(same), ctx));
  assert.equal(r.status, 500);
});

test("redactSecrets masks key-like values", () => {
  const s = redactSecrets("bad AIzaSyA1234567890abcdefghijk and gsk_abcdefghijklmnopqrstuv and postgres://u:pw123@h/db and xoxb-1-2-abc");
  assert.ok(!s.includes("AIzaSyA1234567890"));
  assert.ok(!s.includes("gsk_abcdefghij"));
  assert.ok(!s.includes("pw123"));
  assert.ok(!s.includes("xoxb-1-2-abc"));
});

test("canReprocess: failed ✓, stale processing/pending ✓, fresh ✗, indexed ✗", () => {
  const now = Date.parse("2026-12-02T12:00:00Z");
  const fresh = "2026-12-02T11:55:00Z";
  const stale = "2026-12-02T11:49:00Z";
  assert.equal(canReprocess({ status: "failed", processing_started_at: null, updated_at: fresh }, now), true);
  assert.equal(canReprocess({ status: "processing", processing_started_at: stale, updated_at: fresh }, now), true);
  assert.equal(canReprocess({ status: "processing", processing_started_at: fresh, updated_at: fresh }, now), false);
  assert.equal(canReprocess({ status: "indexed", processing_started_at: null, updated_at: stale }, now), false);
  assert.equal(canReprocess({ status: "pending", processing_started_at: null, updated_at: fresh }, now), false);
  assert.equal(canReprocess({ status: "pending", processing_started_at: null, updated_at: stale }, now), true, "stuck in pending");
});

test("adminRoute: auth service unreachable → 503 with a retry hint, not 401", async () => {
  const route = createAdminRoute(async () => {
    throw new ServiceUnavailableError("Couldn't reach the sign-in service — try again");
  })(async () => json({ ok: true }));
  const r = await body(await route(req(same), ctx));
  assert.equal(r.status, 503);
  assert.deepEqual(r.json, { ok: false, error: "Couldn't reach the sign-in service — try again" });
});

test("isTransientAuthError: network/timeout/5xx ✓, real auth failures ✗", () => {
  assert.equal(isTransientAuthError({ name: "AuthRetryableFetchError", status: 0 }), true);
  assert.equal(isTransientAuthError({ name: "PostgrestError", code: "", status: 0 }), true);
  assert.equal(isTransientAuthError({ name: "AuthApiError", status: 503 }), true);
  assert.equal(isTransientAuthError({ name: "AuthSessionMissingError", status: 400 }), false);
  assert.equal(isTransientAuthError({ name: "AuthApiError", status: 403, code: "bad_jwt" }), false);
  assert.equal(isTransientAuthError(null), false);
});
