import "server-only";
import { createHmac } from "node:crypto";
import { Client } from "pg";
import type { ProviderType } from "@/lib/settings-schema";
import { assertPublicHost, assertPublicUrl, BlockedHostError } from "./net-guard";

export type TestResult = {
  ok: boolean;
  message: string;
  latencyMs: number;
  details?: Record<string, unknown>;
};

type TestInput = {
  provider: ProviderType;
  config: Record<string, string>;
  secrets: Record<string, string>;
};

const TIMEOUT_MS = 8_000;

function timed<T>(fn: () => Promise<T>) {
  const start = performance.now();
  return fn().then((value) => ({ value, ms: Math.round(performance.now() - start) }));
}

async function httpStatusMessage(res: Response) {
  let hint = "";
  try {
    const body = (await res.json()) as { error?: { message?: string } | string };
    const msg = typeof body.error === "string" ? body.error : body.error?.message;
    if (msg) hint = `: ${msg.slice(0, 160)}`;
  } catch {
    /* non-JSON body */
  }
  return `HTTP ${res.status}${hint}`;
}

// ---------------------------------------------------------------------------

async function testGemini({ secrets }: TestInput): Promise<Omit<TestResult, "latencyMs">> {
  if (!secrets.api_key) return { ok: false, message: "API key not set" };
  const res = await fetch("https://generativelanguage.googleapis.com/v1beta/models?pageSize=1000", {
    headers: { "x-goog-api-key": secrets.api_key },
    signal: AbortSignal.timeout(TIMEOUT_MS),
    cache: "no-store",
  });
  if (!res.ok) return { ok: false, message: await httpStatusMessage(res) };
  const body = (await res.json()) as {
    models?: { name: string; supportedGenerationMethods?: string[] }[];
  };
  const all = body.models ?? [];
  const strip = (n: string) => n.replace(/^models\//, "");
  const models = all.filter((m) => m.supportedGenerationMethods?.includes("generateContent")).map((m) => strip(m.name));
  const embedding_models = all
    .filter((m) => m.supportedGenerationMethods?.some((g) => g === "embedContent" || g === "batchEmbedContents"))
    .map((m) => strip(m.name));
  return {
    ok: true,
    message: `Connected · ${models.length} chat models, ${embedding_models.length} embedding models`,
    details: { models, embedding_models },
  };
}

async function testGroq({ secrets }: TestInput): Promise<Omit<TestResult, "latencyMs">> {
  if (!secrets.api_key) return { ok: false, message: "API key not set" };
  const res = await fetch("https://api.groq.com/openai/v1/models", {
    headers: { Authorization: `Bearer ${secrets.api_key}` },
    signal: AbortSignal.timeout(TIMEOUT_MS),
    cache: "no-store",
  });
  if (!res.ok) return { ok: false, message: await httpStatusMessage(res) };
  const body = (await res.json()) as { data?: { id: string; active?: boolean }[] };
  const ids = (body.data ?? []).filter((m) => m.active !== false).map((m) => m.id).sort();
  const audio_models = ids.filter((id) => /whisper/i.test(id));
  const models = ids.filter((id) => !/whisper|tts|guard/i.test(id));
  return {
    ok: true,
    message: `Connected · ${models.length} chat models`,
    details: { models, audio_models },
  };
}

async function testSlack({ secrets }: TestInput): Promise<Omit<TestResult, "latencyMs">> {
  if (!secrets.bot_token) return { ok: false, message: "Bot token not set" };
  if (!secrets.bot_token.startsWith("xoxb-")) return { ok: false, message: "Bot token should start with xoxb-" };
  const res = await fetch("https://slack.com/api/auth.test", {
    method: "POST",
    headers: { Authorization: `Bearer ${secrets.bot_token}` },
    signal: AbortSignal.timeout(TIMEOUT_MS),
    cache: "no-store",
  });
  const body = (await res.json()) as { ok: boolean; error?: string; team?: string; user?: string; bot_id?: string; team_id?: string };
  if (!body.ok) return { ok: false, message: `Slack auth.test failed: ${body.error ?? res.status}` };

  const signingOk = /^[a-f0-9]{32}$/i.test(secrets.signing_secret ?? "");
  return {
    ok: signingOk,
    message: signingOk
      ? `Connected as @${body.user} in ${body.team}`
      : `Token OK (@${body.user} in ${body.team}) but signing secret is missing or not 32 hex chars`,
    details: { team: body.team, team_id: body.team_id, bot_user: body.user, bot_id: body.bot_id },
  };
}

async function testPostgres({ config, secrets }: TestInput): Promise<Omit<TestResult, "latencyMs">> {
  if (!secrets.connection_string) return { ok: false, message: "Connection string not set" };
  let url: URL;
  try {
    url = new URL(secrets.connection_string);
  } catch {
    return { ok: false, message: "Connection string is not a valid postgresql:// URL" };
  }
  if (url.protocol !== "postgres:" && url.protocol !== "postgresql:") {
    return { ok: false, message: "Connection string must start with postgresql://" };
  }
  await assertPublicHost(url.hostname);

  // SSL is controlled by the UI setting, not by query params in the string.
  for (const p of ["sslmode", "ssl", "sslcert", "sslkey", "sslrootcert", "uselibpqcompat"]) url.searchParams.delete(p);
  const mode = config.ssl_mode ?? "require";
  const client = new Client({
    connectionString: url.toString(),
    ssl: mode === "disable" ? false : { rejectUnauthorized: mode !== "no-verify" },
    connectionTimeoutMillis: TIMEOUT_MS,
    statement_timeout: 5_000,
    query_timeout: 5_000,
    application_name: "vaishnavi-brain-os-healthcheck",
  });
  try {
    await client.connect();
    const r = await client.query<{ version: string; db: string }>("select version() as version, current_database() as db");
    const version = r.rows[0]?.version?.split(" ").slice(0, 2).join(" ") ?? "PostgreSQL";
    return { ok: true, message: `Connected · ${version} · db "${r.rows[0]?.db}"`, details: { version } };
  } finally {
    await client.end().catch(() => {});
  }
}

async function testRestApi({ config, secrets }: TestInput): Promise<Omit<TestResult, "latencyMs">> {
  const base = await assertPublicUrl(config.base_url ?? "");
  const path = `${base.pathname.replace(/\/$/, "")}/${(config.health_path || "").replace(/^\//, "")}`;
  const target = new URL(path, base.origin);
  if (target.origin !== base.origin) return { ok: false, message: "Health path must stay on the base URL host" };
  const headers: Record<string, string> = { Accept: "application/json" };
  const auth = config.auth_type ?? "bearer";
  if (auth !== "none" && secrets.api_key) {
    if (auth === "bearer") headers.Authorization = `Bearer ${secrets.api_key}`;
    if (auth === "header") headers[config.auth_header_name || "X-API-Key"] = secrets.api_key;
  }
  const res = await fetch(target, {
    headers,
    redirect: "manual",
    signal: AbortSignal.timeout(TIMEOUT_MS),
    cache: "no-store",
  });
  if (res.status >= 300 && res.status < 400) {
    return { ok: false, message: `Got redirect (HTTP ${res.status}) — use the final URL as base URL` };
  }
  return res.ok
    ? { ok: true, message: `Reachable · HTTP ${res.status}`, details: { status: res.status } }
    : { ok: false, message: await httpStatusMessage(res) };
}

async function testWebhook({ config, secrets }: TestInput): Promise<Omit<TestResult, "latencyMs">> {
  const url = await assertPublicUrl(config.url ?? "");
  const body = JSON.stringify({ type: "vaishnavi.connection_test", sent_at: new Date().toISOString() });
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (secrets.signing_secret) {
    headers["X-Signature"] = `sha256=${createHmac("sha256", secrets.signing_secret).update(body).digest("hex")}`;
  }
  const res = await fetch(url, {
    method: "POST",
    headers,
    body,
    redirect: "manual",
    signal: AbortSignal.timeout(TIMEOUT_MS),
    cache: "no-store",
  });
  return res.ok
    ? { ok: true, message: `Delivered · HTTP ${res.status}`, details: { status: res.status } }
    : { ok: false, message: await httpStatusMessage(res) };
}

const testers: Record<ProviderType, (i: TestInput) => Promise<Omit<TestResult, "latencyMs">>> = {
  gemini: testGemini,
  groq: testGroq,
  slack: testSlack,
  postgres: testPostgres,
  rest_api: testRestApi,
  webhook: testWebhook,
};

export async function runConnectionTest(input: TestInput): Promise<TestResult> {
  try {
    const { value, ms } = await timed(() => testers[input.provider](input));
    return { ...value, latencyMs: ms };
  } catch (err) {
    const message =
      err instanceof BlockedHostError
        ? err.message
        : err instanceof Error && err.name === "TimeoutError"
          ? `Timed out after ${TIMEOUT_MS / 1000}s`
          : err instanceof Error
            ? redact(err.message, input.secrets)
            : "Unknown error";
    return { ok: false, message, latencyMs: 0 };
  }
}

/** Make sure no secret value is ever echoed back via an error message. */
function redact(message: string, secrets: Record<string, string>) {
  const values = Object.values(secrets).filter(Boolean);
  for (const v of [...values]) {
    try {
      const u = new URL(v); // connection strings: also redact the bare password/user
      if (u.password) values.push(decodeURIComponent(u.password), u.password);
    } catch {
      /* not a URL */
    }
  }
  let out = message.slice(0, 300);
  for (const v of values.sort((a, b) => b.length - a.length)) {
    if (v.length >= 4) out = out.split(v).join("[redacted]");
  }
  return out;
}
