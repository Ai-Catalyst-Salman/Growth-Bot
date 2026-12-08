import { test } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

/**
 * Security audit regression suite: admin auth gates, CSRF, SSRF, secret
 * redaction, Slack signatures, redirects, headers, bundle/env hygiene and the
 * Supabase schema's RLS / function lockdown. Static checks read the source tree.
 */

const ROOT = new URL("..", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1");
const read = (p: string) => readFileSync(join(ROOT, p), "utf8");
function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(join(ROOT, dir))) {
    const p = `${dir}/${name}`;
    if (statSync(join(ROOT, p)).isDirectory()) walk(p, out);
    else out.push(p);
  }
  return out;
}

const { createAdminRoute, redactSecrets } = await import("../src/lib/api-core.ts");
const { UserError } = await import("../src/lib/knowledge/pipeline.ts");
const { assertPublicUrl, isBlockedAddress, BlockedHostError } = await import("../src/lib/integrations/net-guard.ts");
const { normalizeLlmBaseUrl } = await import("../src/lib/settings-schema.ts");
const { scrubSecrets } = await import("../src/lib/secrets.ts");
const { safeErrorMessage, safeDbMessage } = await import("../src/lib/safe-error.ts");
const { verifySlackSignature } = await import("../src/lib/slack/core.ts");
const { safeNextPath } = await import("../src/lib/safe-redirect.ts");
const { securityHeaders, contentSecurityPolicy } = await import("../src/lib/security-headers.ts");
const { validateAudioFile, validateTextFile, storagePathFor, sanitizeFilename } = await import("../src/lib/knowledge/files.ts");

const quiet = async <T,>(fn: () => Promise<T> | T): Promise<T> => {
  const e = console.error;
  console.error = () => {};
  try {
    return await fn();
  } finally {
    console.error = e;
  }
};

// =========================================================== 1. Admin API auth + CSRF

const ADMIN = { id: "00000000-0000-0000-0000-000000000001", email: "a@x.test" };
const req = (method: string, headers: Record<string, string>) => new Request("http://localhost:3000/api/admin/rules", { method, headers });
const sameOrigin = { origin: "http://localhost:3000", host: "localhost:3000" };

for (const method of ["GET", "POST", "PUT", "PATCH", "DELETE"]) {
  test(`/api/admin ${method}: no session → 401 and the handler (DB) never runs`, async () => {
    let ran = false;
    const route = createAdminRoute(async () => null)(async () => {
      ran = true;
      return new Response("secret data");
    });
    const res = await route(req(method, sameOrigin), { params: Promise.resolve({}) });
    assert.equal(res.status, 401);
    assert.deepEqual(await res.json(), { ok: false, error: "Not authorized" });
    assert.equal(ran, false);
  });

  test(`/api/admin ${method}: cross-site request → 403 before any auth or DB call`, async () => {
    let authChecked = false;
    const route = createAdminRoute(async () => {
      authChecked = true;
      return ADMIN;
    })(async () => new Response("x"));
    const variants: Record<string, string>[] = [
      { origin: "https://evil.example", host: "localhost:3000" },
      { origin: "null", host: "localhost:3000" },
      { host: "localhost:3000", "sec-fetch-site": "cross-site" },
      { host: "localhost:3000" }, // no Origin and no Sec-Fetch-Site (e.g. bare curl)
    ];
    for (const headers of variants) {
      const res = await route(req(method, headers), { params: Promise.resolve({}) });
      assert.equal(res.status, 403);
    }
    assert.equal(authChecked, false);
  });
}

test("/api/admin: unexpected errors → 500 'Internal error' with no stack, DB detail or secret", async () => {
  const route = createAdminRoute(async () => ADMIN)(async () => {
    throw new Error('relation "public.raw_inputs" does not exist; key=gsk_ABCDEFGHIJKLMNOPQRST at /srv/app/x.ts:1:1');
  });
  const res = await quiet(() => route(req("POST", sameOrigin), { params: Promise.resolve({}) }));
  assert.equal(res.status, 500);
  const body = await res.text();
  assert.equal(body, JSON.stringify({ ok: false, error: "Internal error" }));
  assert.equal(res.headers.get("cache-control"), "no-store");
});

test("/api/admin: UserError messages are the only text passed through (400)", async () => {
  const route = createAdminRoute(async () => ADMIN)(async () => {
    throw new UserError("Choose a file to upload");
  });
  const res = await route(req("POST", sameOrigin), { params: Promise.resolve({}) });
  assert.equal(res.status, 400);
  assert.equal((await res.json()).error, "Choose a file to upload");
});

test("static: every /api/admin route handler is wrapped in adminRoute", () => {
  const routes = walk("src/app/api/admin").filter((p) => p.endsWith("/route.ts"));
  assert.ok(routes.length >= 14, `found ${routes.length} admin routes`);
  for (const r of routes) {
    const src = read(r);
    const handlers = [...src.matchAll(/export\s+(?:const|async function|function)\s+(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\b[^\n]*/g)];
    assert.ok(handlers.length > 0, `${r} exports no handlers`);
    for (const h of handlers) assert.match(h[0], /=\s*adminRoute\(/, `${r}: ${h[1]} is not wrapped in adminRoute`);
  }
});

test("static: every Server Action checks assertAdmin() before doing anything (except signOut)", () => {
  const files = walk("src").filter((p) => /\.(ts|tsx)$/.test(p) && /^\s*["']use server["']/.test(read(p)));
  assert.ok(files.length >= 2);
  for (const f of files) {
    const src = read(f);
    for (const m of src.matchAll(/export async function (\w+)\([^)]*\)[^{]*\{([\s\S]*?)\n\}/g)) {
      const [, name, body] = m;
      if (name === "signOut") continue;
      const firstStatements = body.split("\n").slice(0, 4).join("\n");
      assert.match(firstStatements, /await assertAdmin\(\)/, `${f}: ${name} doesn't start with assertAdmin()`);
    }
  }
});

test("static: every /admin page awaits requireAdmin()/requireAdminOrOutage() before loading data", () => {
  const pages = walk("src/app/admin").filter((p) => /\/(page|layout)\.tsx$/.test(p));
  for (const p of pages) {
    const src = read(p);
    if (!/createAdminClient|Deps\(\)|getOverview|getUsage|list\w*\(|getRuntimeConfig|getPersona/.test(src)) continue;
    assert.match(src, /await requireAdmin(OrOutage)?\(\)/, `${p} loads data without an admin check`);
    const guard = src.search(/await requireAdmin(OrOutage)?\(\)/);
    const firstData = src.search(/await (?:Promise\.all|create\w+Deps|getOverview|getUsage|list\w+|getRuntimeConfig|getPersona)/);
    if (firstData !== -1) assert.ok(guard < firstData, `${p}: data is loaded before the admin check`);
  }
});

test("static: the auth proxy covers /admin and /api/admin (only Slack webhooks + static files skip it)", () => {
  const src = read("src/proxy.ts");
  assert.match(src, /\(\?!api\/slack\/\|_next\/static\|_next\/image\|favicon\.ico/);
  assert.match(read("src/lib/supabase/proxy.ts"), /!signedIn && pathname\.startsWith\("\/admin"\)/);
});

// =========================================================== 2. Login redirect

test("safeNextPath: only same-origin /admin paths; no open redirects", () => {
  for (const ok of ["/admin", "/admin/knowledge", "/admin/logs?status=queued", "/admin#x"]) assert.equal(safeNextPath(ok), ok);
  for (const bad of [
    null,
    "",
    "https://evil.example/admin",
    "//evil.example",
    "/admin//evil.example",
    "/admin\\evil.example",
    "/\\evil.example",
    "/administrator",
    "/admin.evil.example",
    "javascript:alert(1)",
    "/admin/\n/evil",
    `/admin/${"a".repeat(600)}`,
  ]) {
    assert.equal(safeNextPath(bad), "/admin", `allowed ${JSON.stringify(bad)}`);
  }
});

// =========================================================== 3. SSRF

test("SSRF: loopback, private, link-local/metadata, CGNAT and IPv6-embedded IPv4 are blocked", () => {
  for (const ip of [
    "127.0.0.1",
    "0.0.0.0",
    "10.1.2.3",
    "172.16.0.1",
    "172.31.255.255",
    "192.168.1.1",
    "169.254.169.254",
    "100.64.0.1",
    "::1",
    "::",
    "::ffff:127.0.0.1",
    "::ffff:7f00:1",
    "::ffff:a9fe:a9fe",
    "::7f00:1",
    "64:ff9b::a9fe:a9fe",
    "2002:a9fe:a9fe::",
    "2001:0:4136:e378:8000:63bf:3fff:fdd2",
    "fc00::1",
    "fd12:3456::1",
    "fe80::1",
    "not-an-ip",
  ]) {
    assert.equal(isBlockedAddress(ip), true, `${ip} must be blocked`);
  }
  for (const ip of ["8.8.8.8", "1.1.1.1", "2606:4700:4700::1111", "::ffff:8.8.8.8"]) assert.equal(isBlockedAddress(ip), false, `${ip} is public`);
});

test("SSRF: URL forms (decimal/hex IPs, bracketed IPv6, localhost, .internal, creds, non-http) are rejected", async () => {
  for (const u of [
    "http://localhost/v1",
    "http://LOCALHOST:8080",
    "http://127.0.0.1/",
    "http://0.0.0.0/",
    "http://169.254.169.254/latest/meta-data/",
    "http://2130706433/",
    "http://0x7f.1/",
    "http://127.1/",
    "http://[::1]/",
    "http://[::ffff:127.0.0.1]/",
    "http://[::127.0.0.1]/",
    "http://[64:ff9b::a9fe:a9fe]/",
    "http://metadata.google.internal/",
    "http://printer.local/",
    "https://user:pass@api.example.com/",
    "file:///etc/passwd",
    "gopher://127.0.0.1:6379/",
  ]) {
    await assert.rejects(assertPublicUrl(u), (e: Error) => e instanceof BlockedHostError || e instanceof TypeError, `${u} must be blocked`);
  }
  assert.equal((await assertPublicUrl("https://8.8.8.8/v1")).hostname, "8.8.8.8");
});

test("custom LLM Base URL: https-only in production; no creds/query; normalised", () => {
  assert.throws(() => normalizeLlmBaseUrl("http://api.example.com/v1", true), /must start with https/);
  assert.throws(() => normalizeLlmBaseUrl("https://k:s@api.example.com/v1", true), /API key field/);
  assert.throws(() => normalizeLlmBaseUrl("https://api.example.com/v1?x=1", true), /must not contain/);
  assert.throws(() => normalizeLlmBaseUrl("javascript:alert(1)", true));
  assert.equal(normalizeLlmBaseUrl("https://integrate.api.nvidia.com/v1///", true), "https://integrate.api.nvidia.com/v1");
  assert.match(read("src/lib/config.ts"), /await assertPublicUrl\(baseUrl\)/, "SSRF guard re-checked at call time");
  assert.match(read("src/lib/knowledge/providers.ts"), /redirect: custom \? "manual"/, "custom providers never follow redirects");
});

// =========================================================== 4. Secret redaction

test("scrubSecrets redacts every provider key / token shape", () => {
  const secrets = [
    "nvapi-AbCdEfGhIjKlMnOpQrStUvWx",
    "gsk_AbCdEfGhIjKlMnOpQrStUvWx",
    "sk-AbCdEfGhIjKlMnOpQrStUvWx",
    "sk-or-v1-AbCdEfGhIjKlMnOpQr",
    "sk-ant-api03-AbCdEfGhIjKlMnOp",
    "xoxb-1234567890-ABCDEFGHIJ",
    "xoxp-1234567890-ABCDEFGHIJ",
    "xapp-1-A0123456789-abcdef",
    "AIzaSyAbCdEfGhIjKlMnOpQrStUv",
    "sb_secret_AbCdEfGhIjKlMnOp",
    "eyJhbGciOiJIUzI1NiJ9.eyJyb2xlIjoic2VydmljZV9yb2xlIn0.c2lnbmF0dXJl",
  ];
  for (const s of secrets) {
    const out = scrubSecrets(`provider said: invalid key ${s} (retry)`);
    assert.ok(!out.includes(s), `${s.slice(0, 8)}… leaked`);
    assert.match(out, /\[redacted\]/);
  }
  assert.doesNotMatch(scrubSecrets("Authorization: Bearer abc.DEF-123_xyz=="), /abc\.DEF/);
  assert.equal(scrubSecrets("postgres://app:hunter2@db.example.com/x"), "postgres://app:[redacted]@db.example.com/x");
  assert.ok(!redactSecrets("x gsk_AbCdEfGhIjKlMnOpQrStUvWx").includes("gsk_Ab"));
});

test("server-action errors: Postgres/PostgREST/network details are replaced; secrets scrubbed", async () => {
  await quiet(() => {
    for (const msg of [
      'system_settings read failed: relation "public.system_settings" does not exist',
      'duplicate key value violates unique constraint "external_integrations_slug_key"',
      "PGRST116: JSON object requested, multiple rows returned",
      "permission denied for table external_integrations",
      "TypeError: fetch failed",
      "getaddrinfo ENOTFOUND db.internal",
    ]) {
      assert.equal(safeErrorMessage(new Error(msg), "t"), "Something went wrong — check the server log", msg);
    }
    assert.equal(safeErrorMessage("not an Error object", "t"), "Something went wrong — check the server log");
    assert.equal(safeErrorMessage(new Error("Base URL must start with https://"), "t"), "Base URL must start with https://");
    assert.ok(!safeErrorMessage(new Error("Invalid key nvapi-AbCdEfGhIjKlMnOpQrSt"), "t").includes("nvapi-AbCd"));
    assert.equal(safeDbMessage({ message: 'relation "x" does not exist', code: "42P01" }, "t"), "Database error — check the server log");
    assert.equal(safeDbMessage({ message: "duplicate key …", code: "23505" }, "t"), "That name is already in use");
  });
  const actions = read("src/app/admin/settings/actions.ts");
  assert.doesNotMatch(actions, /error:\s*(error|readErr|err)\.message/, "no raw Supabase error.message returned to the browser");
});

// =========================================================== 5. Slack signatures

test("Slack: valid v0 signature accepted; tampered, wrong secret, expired, future, malformed and missing rejected", () => {
  const secret = "8f742231b10e8888abcd99yyyzzz85a5";
  const body = '{"type":"event_callback","event":{"text":"hi"}}';
  const nowS = 1_765_000_000;
  const sign = (ts: number, b = body, s = secret) => `v0=${createHmac("sha256", s).update(`v0:${ts}:${b}`).digest("hex")}`;
  const check = (o: Partial<{ secret: string; timestamp: string | null; signature: string | null; body: string }>) =>
    verifySlackSignature({ secret, timestamp: String(nowS), signature: sign(nowS), body, nowS, ...o });

  assert.equal(check({}), true);
  assert.equal(check({ body: body.replace("hi", "pwned") }), false, "tampered body");
  assert.equal(check({ signature: sign(nowS, body, "other-secret") }), false, "wrong secret");
  assert.equal(check({ timestamp: String(nowS - 301), signature: sign(nowS - 301) }), false, "older than 5 minutes (replay)");
  assert.equal(check({ timestamp: String(nowS + 301), signature: sign(nowS + 301) }), false, "too far in the future");
  assert.equal(check({ timestamp: String(nowS - 299), signature: sign(nowS - 299) }), true, "inside the window");
  assert.equal(check({ signature: sign(nowS).replace("v0=", "v1=") }), false);
  assert.equal(check({ signature: sign(nowS).slice(0, -2) }), false, "truncated signature");
  assert.equal(check({ signature: null }), false);
  assert.equal(check({ timestamp: null }), false);
  assert.equal(check({ timestamp: "1e9" }), false);
  assert.equal(check({ secret: "" }), false);
  assert.match(read("src/lib/slack/core.ts"), /timingSafeEqual\(given, expected\)/, "constant-time comparison");
  assert.match(read("src/app/api/slack/events/route.ts"), /if \(!ok\) return plain\(401\)/);
});

// =========================================================== 6. Uploads

test("uploads: magic-byte + extension validation, size caps, no path traversal", () => {
  const enc = (s: string) => new TextEncoder().encode(s);
  assert.equal(validateAudioFile("x.mp3", enc("<?php system($_GET[c]); ?>")).ok, false, "script renamed to .mp3");
  assert.equal(validateAudioFile("x.php", enc("ID3....")).ok, false, "wrong extension");
  assert.equal(validateAudioFile("x.wav", new Uint8Array(26_214_401)).ok, false, "over 25 MB");
  assert.equal(validateTextFile("x.txt", Uint8Array.from([0x4d, 0x5a, 0x90, 0])).ok, false, "PE binary renamed to .txt");
  assert.equal(validateTextFile("x.txt", new Uint8Array(2_097_153).fill(97)).ok, false, "over 2 MB");
  assert.equal(validateTextFile("x.html", enc("<script>")).ok, false);
  assert.equal(sanitizeFilename("../../etc/passwd"), "passwd");
  assert.equal(sanitizeFilename("..\\..\\win.ini"), "win.ini");
  assert.throws(() => storagePathFor("text_file", "../../x", "txt"));
  assert.throws(() => storagePathFor("text_file", "00000000-0000-0000-0000-000000000000", "../x"));
  for (const r of ["transcribe", "upload"]) {
    const src = read(`src/app/api/admin/knowledge/${r}/route.ts`);
    assert.match(src, /content-length/, `${r}: rejects oversized bodies before parsing`);
    assert.match(src, /file\.size > LIMITS\./, `${r}: per-file size cap`);
  }
  assert.doesNotMatch(read("src/app/api/admin/knowledge/transcribe/route.ts"), /uploadObject|insertSource|storage\.from/, "audio is never stored");
});

// =========================================================== 7. Headers, source maps, bundle/env hygiene

test("security headers: CSP, frame denial, nosniff, referrer, permissions, HSTS (prod)", () => {
  const prod = Object.fromEntries(securityHeaders({ dev: false, supabaseUrl: "https://abc.supabase.co" }).map((h) => [h.key, h.value]));
  assert.equal(prod["X-Frame-Options"], "DENY");
  assert.equal(prod["X-Content-Type-Options"], "nosniff");
  assert.equal(prod["Referrer-Policy"], "strict-origin-when-cross-origin");
  assert.match(prod["Permissions-Policy"], /camera=\(\)/);
  assert.match(prod["Strict-Transport-Security"], /max-age=\d{8}/);
  const csp = prod["Content-Security-Policy"];
  for (const d of ["default-src 'self'", "object-src 'none'", "base-uri 'self'", "form-action 'self'", "frame-ancestors 'none'", "upgrade-insecure-requests"]) {
    assert.ok(csp.includes(d), `CSP missing ${d}`);
  }
  assert.match(csp, /connect-src 'self' https:\/\/abc\.supabase\.co wss:\/\/abc\.supabase\.co/);
  assert.doesNotMatch(csp, /unsafe-eval/, "no eval in production");
  assert.doesNotMatch(csp, /\*/, "no wildcards");
  assert.match(contentSecurityPolicy({ dev: true }), /unsafe-eval/, "dev needs eval for HMR");
  assert.equal(securityHeaders({ dev: true }).some((h) => h.key === "Strict-Transport-Security"), false);
});

test("next.config: no browser source maps, no X-Powered-By, headers on every path", () => {
  const cfg = read("next.config.ts");
  assert.match(cfg, /productionBrowserSourceMaps:\s*false/);
  assert.doesNotMatch(cfg, /productionBrowserSourceMaps:\s*true/);
  assert.match(cfg, /poweredByHeader:\s*false/);
  assert.match(cfg, /source:\s*"\/:path\*",\s*headers:\s*securityHeaders\(/);
});

test("env: only NEXT_PUBLIC_SUPABASE_URL / _ANON_KEY are public; server secrets never referenced in client code", () => {
  const files = walk("src").filter((p) => /\.(ts|tsx)$/.test(p));
  const publicVars = new Set(files.flatMap((f) => [...read(f).matchAll(/NEXT_PUBLIC_[A-Z0-9_]+/g)].map((m) => m[0])));
  assert.deepEqual([...publicVars].sort(), ["NEXT_PUBLIC_SUPABASE_ANON_KEY", "NEXT_PUBLIC_SUPABASE_URL"]);

  const serverOnly = /@\/lib\/(config|crypto|env|auth|api|usage|overview)["']|@\/lib\/supabase\/(admin|server)["']|\/deps["']|knowledge\/(providers|pipeline|files)["']|integrations\/|secrets-store/;
  for (const f of files.filter((p) => /^\s*["']use client["']/.test(read(p)))) {
    const src = read(f);
    assert.doesNotMatch(src, /SUPABASE_SERVICE_ROLE_KEY|APP_ENCRYPTION_KEY|api_key|signing_secret|bot_token/, `${f} mentions a server secret`);
    for (const imp of src.matchAll(/^import[^"']*["']([^"']+)["']/gm)) {
      assert.doesNotMatch(`"${imp[1]}"`, serverOnly, `${f} imports server-only module ${imp[1]}`);
    }
  }
  for (const f of ["src/lib/crypto.ts", "src/lib/config.ts", "src/lib/supabase/admin.ts", "src/lib/supabase/server.ts", "src/lib/auth.ts"]) {
    assert.match(read(f), /^import "server-only";/m, `${f} must be server-only`);
  }
  const gitignore = read(".gitignore");
  assert.match(gitignore, /^\.env\*?$/m, ".env files are git-ignored");
  assert.deepEqual(gitignore.match(/^!\.env.*$/gm), ["!.env.example"], "only the example env file is un-ignored");
});

test("production build (if present): no browser source maps and no server secret values in client chunks", (t) => {
  const dir = ".next/static";
  if (!existsSync(join(ROOT, dir))) return t.skip("no production build in .next — run `npm run build` first");
  const files = walk(dir);
  assert.deepEqual(files.filter((f) => f.endsWith(".map")), [], "source maps shipped to the browser");
  const env = existsSync(join(ROOT, ".env.local")) ? read(".env.local") : "";
  const secretValues = ["SUPABASE_SERVICE_ROLE_KEY", "APP_ENCRYPTION_KEY"]
    .map((k) => env.match(new RegExp(`^${k}=(.+)$`, "m"))?.[1]?.trim().replace(/^["']|["']$/g, ""))
    .filter((v): v is string => Boolean(v && v.length >= 16));
  for (const f of files.filter((p) => /\.(js|css|html|json|txt)$/.test(p))) {
    const src = read(f);
    for (const v of secretValues) assert.ok(!src.includes(v), `a server secret value is bundled in ${relative(ROOT, join(ROOT, f))}`);
    assert.doesNotMatch(src, /(gsk_|nvapi-|xoxb-|xoxp-|sb_secret_)[0-9A-Za-z_-]{16,}/, `secret-shaped token in ${f}`);
  }
});

// =========================================================== 8. Supabase schema: RLS, functions, storage

test("schema.sql: RLS on every table, no anon grants/policies, secret columns not readable", () => {
  const sql = read("supabase/schema.sql");
  const tables = [...sql.matchAll(/create table if not exists public\.(\w+)/g)].map((m) => m[1]);
  assert.ok(tables.length >= 10, `found ${tables.length} tables`);
  const loopTables = sql.match(/foreach t in array array\[([^\]]+)\]/)?.[1] ?? "";
  for (const t of tables) {
    const rls = new RegExp(`alter table public\\.${t} enable row level security`).test(sql) || loopTables.includes(`'${t}'`);
    assert.ok(rls, `RLS not enabled on public.${t}`);
  }
  assert.doesNotMatch(sql, /create policy[^;]*\bto (anon|public)\b/i, "no policies for anon/public");
  assert.doesNotMatch(sql, /grant [^;]* to [^;]*\banon\b/i, "nothing granted to anon");
  for (const p of sql.matchAll(/create policy[^;]*for (?:all|select|insert|update|delete) to authenticated([^;]*);/gi)) {
    assert.match(p[1], /is_admin\(\)/, "every authenticated policy is admin-only");
  }
  // Ciphertext columns are excluded from the authenticated column grants.
  assert.doesNotMatch(sql.match(/grant select \(([^)]*)\)\s+on public\.external_integrations/)![1], /secret_ciphertext|secrets\b/);
  assert.doesNotMatch(sql.match(/grant select \(([^)]*)\)\s+on public\.system_settings/)![1], /secret_ciphertext/);
});

test("schema.sql: SECURITY DEFINER functions pin search_path; service-role helpers are locked down", () => {
  const sql = read("supabase/schema.sql");
  const fns = [...sql.matchAll(/create or replace function (public\.\w+)\(([\s\S]*?)\$\$;/g)];
  assert.ok(fns.length >= 6);
  for (const [whole, name] of fns) {
    if (/security definer/i.test(whole)) assert.match(whole, /set search_path = ''/, `${name}: SECURITY DEFINER without a pinned search_path`);
  }
  for (const fn of ["admin_usage_stats()", "replace_document_chunks(uuid, text, jsonb)", "replace_pending_rules(uuid, jsonb)"]) {
    const esc = fn.replace(/[()]/g, "\\$&");
    assert.match(sql, new RegExp(`revoke all on function public\\.${esc} from public, anon, authenticated;`), `${fn} not revoked from public/anon/authenticated`);
    assert.match(sql, new RegExp(`grant execute on function public\\.${esc} to service_role;`), `${fn} not granted to service_role only`);
  }
  assert.match(sql, /revoke all on function public\.is_admin\(\) from public, anon;/);
});

test("schema.sql: raw-sources bucket is private and admin-only", () => {
  const sql = read("supabase/schema.sql");
  assert.match(sql, /'raw-sources', 'raw-sources', false,/, "bucket must not be public");
  const storagePolicies = [...sql.matchAll(/create policy "raw-sources[^"]*" on storage\.objects([\s\S]*?);/g)];
  assert.equal(storagePolicies.length, 4);
  for (const [, body] of storagePolicies) {
    assert.match(body, /to authenticated/);
    assert.match(body, /bucket_id = 'raw-sources' and \(select public\.is_admin\(\)\)/);
  }
});
