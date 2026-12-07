// Custom OpenAI-compatible LLM providers: validation, encryption, completion, fallback, Test Model.
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";

process.env.APP_ENCRYPTION_KEY = randomBytes(32).toString("base64");

const { encryptJson, decryptJson, maskSecret } = await import("../src/lib/crypto.ts");
const schema = await import("../src/lib/settings-schema.ts");
const { generateJson, extractJsonObject } = await import("../src/lib/knowledge/providers.ts");
const { generateWithFallback } = await import("../src/lib/llm/core.ts");
const { runConnectionTest } = await import("../src/lib/integrations/testers.ts");
const { createRateLimiter } = await import("../src/lib/rate-limit.ts");
type LlmTarget = import("../src/lib/llm/core.ts").LlmTarget;

const KEY = "nvapi-SECRETsecretSECRETsecret123";
const ID = "3f2a1b4c-5d6e-4f70-8a9b-0c1d2e3f4a5b";
const PROMPT = { system: "Reply as JSON", user: "hi" };
const noSleep = async () => {};

type Call = { url: string; init: RequestInit };
function mockFetch(responses: (() => Response)[], calls: Call[] = []): typeof fetch {
  let n = 0;
  return (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init: init ?? {} });
    const make = responses[Math.min(n++, responses.length - 1)];
    return make();
  }) as typeof fetch;
}
const okChat = (content: string) => () => Response.json({ choices: [{ message: { content } }] });

// ------------------------------------------------------------------ validation

test("normalizeLlmBaseUrl strips trailing slashes and keeps the path", () => {
  assert.equal(schema.normalizeLlmBaseUrl("https://integrate.api.nvidia.com/v1///", true), "https://integrate.api.nvidia.com/v1");
  assert.equal(schema.normalizeLlmBaseUrl("  https://openrouter.ai/api/v1/ ", true), "https://openrouter.ai/api/v1");
  assert.equal(schema.normalizeLlmBaseUrl("https://api.together.xyz", true), "https://api.together.xyz");
});

test("normalizeLlmBaseUrl requires https in production, allows http in dev", () => {
  assert.throws(() => schema.normalizeLlmBaseUrl("http://api.example.com/v1", true), /https:\/\//);
  assert.equal(schema.normalizeLlmBaseUrl("http://api.example.com/v1", false), "http://api.example.com/v1");
});

test("normalizeLlmBaseUrl rejects malformed and unsafe URLs", () => {
  for (const bad of ["", "not a url", "ftp://x.com/v1", "javascript:alert(1)"]) {
    assert.throws(() => schema.normalizeLlmBaseUrl(bad, false), Error, bad);
  }
  assert.throws(() => schema.normalizeLlmBaseUrl("https://user:pw@x.com/v1", true), /API key field/);
  assert.throws(() => schema.normalizeLlmBaseUrl("https://x.com/v1?key=1", true), /\?/);
  assert.throws(() => schema.normalizeLlmBaseUrl("https://x.com/v1/chat/completions", true), /without \/chat\/completions/);
});

test("parseModelList dedupes, splits on commas/whitespace, rejects bad ids", () => {
  assert.deepEqual(schema.parseModelList("nvidia/nemotron-3-ultra-550b-a55b, a/b:free\nnvidia/nemotron-3-ultra-550b-a55b"), [
    "nvidia/nemotron-3-ultra-550b-a55b",
    "a/b:free",
  ]);
  assert.throws(() => schema.parseModelList("good, bad<script>"), /invalid characters/);
  assert.throws(() => schema.parseModelList(Array.from({ length: 51 }, (_, i) => `m${i}`).join(",")), /At most/);
});

test("validateProviderConfig normalizes openai_compatible config and reports errors", () => {
  const ok = schema.validateProviderConfig("openai_compatible", { base_url: "https://integrate.api.nvidia.com/v1/", models: "a/b,  c/d" });
  assert.deepEqual(ok.errors, []);
  assert.deepEqual(ok.config, { base_url: "https://integrate.api.nvidia.com/v1", models: "a/b, c/d" });
  const bad = schema.validateProviderConfig("openai_compatible", { base_url: "https://x.com/v1?x=1", models: "" });
  assert.equal(bad.errors.length, 2); // bad URL + models required
});

test("llm settings accept custom:<uuid> providers and reject junk", () => {
  const s = schema.llmSettingsSchema.parse({ provider: `custom:${ID}`, model: "nvidia/nemotron-3-ultra-550b-a55b", fallback_provider: "gemini" });
  assert.equal(s.provider, `custom:${ID}`);
  assert.equal(schema.customLlmId(s.provider), ID);
  assert.equal(schema.customLlmId("custom:not-a-uuid"), null);
  assert.equal(schema.llmSettingsSchema.safeParse({ provider: "openai" }).success, false);
  assert.equal(schema.llmSettingsSchema.safeParse({ fallback_provider: "custom:x" }).success, false);
  assert.equal(schema.llmSettingsSchema.parse({}).provider, "gemini"); // old saved rows still parse
});

// ------------------------------------------------------------------ encryption

test("custom provider API key round-trips through the integration encryption pipeline", () => {
  const aad = `integration:${ID}`;
  const ct = encryptJson({ api_key: KEY }, aad);
  assert.ok(!ct.includes(KEY));
  assert.deepEqual(decryptJson(ct, aad), { api_key: KEY });
  assert.throws(() => decryptJson(ct, "integration:other"), /Decryption failed/);
  assert.ok(!maskSecret(KEY).includes("SECRET"));
});

// ------------------------------------------------------------------ completion

test("generateJson calls {baseUrl}/chat/completions in OpenAI format with Bearer auth", async () => {
  const calls: Call[] = [];
  const text = await generateJson(PROMPT, {
    provider: "openai_compatible",
    baseUrl: "https://integrate.api.nvidia.com/v1",
    model: "nvidia/nemotron-3-ultra-550b-a55b",
    apiKey: KEY,
    temperature: 0.3,
    maxTokens: 500,
    fetchImpl: mockFetch([okChat('<think>hmm</think>```json\n{"answer":"ok"}\n```')], calls),
  });
  assert.equal(text, '{"answer":"ok"}');
  assert.equal(calls[0].url, "https://integrate.api.nvidia.com/v1/chat/completions");
  const headers = calls[0].init.headers as Record<string, string>;
  assert.equal(headers.Authorization, `Bearer ${KEY}`);
  assert.equal(calls[0].init.redirect, "manual");
  const body = JSON.parse(String(calls[0].init.body));
  assert.deepEqual(body, {
    model: "nvidia/nemotron-3-ultra-550b-a55b",
    messages: [
      { role: "system", content: "Reply as JSON" },
      { role: "user", content: "hi" },
    ],
    temperature: 0.3,
    max_tokens: 500,
  });
});

test("generateJson errors carry only status, never the provider body or key", async () => {
  await assert.rejects(
    generateJson(PROMPT, {
      provider: "openai_compatible",
      baseUrl: "https://x.example/v1",
      label: "NVIDIA NIM",
      model: "m",
      apiKey: KEY,
      temperature: 0,
      attempts: 1,
      fetchImpl: mockFetch([() => Response.json({ error: `bad key ${KEY}` }, { status: 401 })]),
    }),
    (err: Error) => err.message === "NVIDIA NIM generation failed (HTTP 401)" && !err.message.includes(KEY),
  );
});

test("extractJsonObject leaves plain JSON alone", () => {
  assert.equal(extractJsonObject('{"a":1}'), '{"a":1}');
  assert.equal(extractJsonObject("no json"), "no json");
});

// ------------------------------------------------------------------ routing + fallback

const targets: Record<string, LlmTarget> = {
  [`custom:${ID}`]: { kind: "openai_compatible", apiKey: KEY, baseUrl: "https://nim.example/v1", label: "NVIDIA NIM" },
  groq: { kind: "groq", apiKey: "gsk_testtesttesttest", label: "Groq" },
};
const resolve = async (p: string) => {
  const t = targets[p];
  if (!t) throw new Error("not configured");
  return t;
};

test("custom provider as primary is called directly", async () => {
  const calls: Call[] = [];
  const r = await generateWithFallback(
    PROMPT,
    { provider: `custom:${ID}`, model: "nim/m", fallback_provider: "groq", fallback_model: "g" },
    { resolve, temperature: 0.2, fetchImpl: mockFetch([okChat('{"x":1}')], calls), sleep: noSleep },
  );
  assert.deepEqual(r, { text: '{"x":1}', model: "nim/m", usedFallback: false });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "https://nim.example/v1/chat/completions");
});

test("falls back to Groq when the custom primary fails", async () => {
  const calls: Call[] = [];
  const r = await generateWithFallback(
    PROMPT,
    { provider: `custom:${ID}`, model: "nim/m", fallback_provider: "groq", fallback_model: "g" },
    {
      resolve,
      temperature: 0.2,
      attempts: 1,
      sleep: noSleep,
      fetchImpl: mockFetch([() => new Response("down", { status: 503 }), okChat('{"y":2}')], calls),
    },
  );
  assert.deepEqual(r, { text: '{"y":2}', model: "g", usedFallback: true });
  assert.equal(calls[1].url, "https://api.groq.com/openai/v1/chat/completions");
});

test("custom provider works as fallback when the primary can't be resolved", async () => {
  const r = await generateWithFallback(
    PROMPT,
    { provider: "gemini", model: "gm", fallback_provider: `custom:${ID}`, fallback_model: "nim/m" },
    { resolve, temperature: 0.2, fetchImpl: mockFetch([okChat('{"z":3}')]), sleep: noSleep },
  );
  assert.equal(r.usedFallback, true);
  assert.equal(r.model, "nim/m");
});

test("no fallback configured → primary error propagates", async () => {
  await assert.rejects(
    generateWithFallback(PROMPT, { provider: `custom:${ID}`, model: "m", fallback_provider: "none", fallback_model: "" }, {
      resolve,
      temperature: 0,
      attempts: 1,
      fetchImpl: mockFetch([() => new Response("", { status: 400 })]),
    }),
    /HTTP 400/,
  );
});

// ------------------------------------------------------------------ Test Model endpoint logic

// Public IP literal: passes the SSRF guard without a DNS lookup.
const CONFIG = { base_url: "https://8.8.8.8/v1", models: "nim/a, nim/b" };

test("Test Model sends a minimal real completion with the chosen model", async () => {
  const calls: Call[] = [];
  const r = await runConnectionTest({
    provider: "openai_compatible",
    config: CONFIG,
    secrets: { api_key: KEY },
    model: "nim/b",
    fetchImpl: mockFetch([okChat("pong")], calls),
  });
  assert.equal(r.ok, true);
  assert.match(r.message, /nim\/b responded · “pong”/);
  assert.equal(typeof r.latencyMs, "number");
  const body = JSON.parse(String(calls[0].init.body));
  assert.equal(body.model, "nim/b");
  assert.equal(body.max_tokens, 16);
  assert.equal(calls[0].url, "https://8.8.8.8/v1/chat/completions");
});

test("Test Model surfaces provider errors without leaking the key", async () => {
  const r = await runConnectionTest({
    provider: "openai_compatible",
    config: CONFIG,
    secrets: { api_key: KEY },
    fetchImpl: mockFetch([() => Response.json({ error: { message: `Invalid API key ${KEY}` } }, { status: 401 })]),
  });
  assert.equal(r.ok, false);
  assert.match(r.message, /^HTTP 401: Invalid API key \[redacted\]/);
  assert.ok(!r.message.includes(KEY));
});

test("Test Model handles thrown errors, redirects, bad shapes, missing key and unknown models", async () => {
  const run = (over: Record<string, unknown>) =>
    runConnectionTest({ provider: "openai_compatible", config: CONFIG, secrets: { api_key: KEY }, ...over });

  const thrown = await run({ fetchImpl: (async () => { throw new Error(`socket closed for ${KEY}`); }) as typeof fetch });
  assert.equal(thrown.ok, false);
  assert.ok(!thrown.message.includes(KEY));

  const timeout = await run({
    fetchImpl: (async () => { throw Object.assign(new Error("t"), { name: "TimeoutError" }); }) as typeof fetch,
  });
  assert.equal(timeout.message, "Timed out after 30s");

  const redirect = await run({ fetchImpl: mockFetch([() => new Response(null, { status: 302 })]) });
  assert.match(redirect.message, /redirect/);

  const shape = await run({ fetchImpl: mockFetch([() => Response.json({ hello: 1 })]) });
  assert.match(shape.message, /not OpenAI chat format/);

  assert.equal((await run({ secrets: {} })).message, "API key not set");
  assert.equal((await run({ model: "other/model" })).message, "Pick one of the saved model IDs");
});

test("Test Model refuses private/internal hosts (SSRF guard)", async () => {
  const r = await runConnectionTest({
    provider: "openai_compatible",
    config: { base_url: "https://169.254.169.254/v1", models: "m" },
    secrets: { api_key: KEY },
    fetchImpl: mockFetch([okChat("pong")]),
  });
  assert.equal(r.ok, false);
  assert.match(r.message, /private\/internal/);
});

test("rate limiter allows N per window per key", () => {
  let t = 0;
  const rl = createRateLimiter(2, 1000, () => t);
  assert.equal(rl.take("a"), true);
  assert.equal(rl.take("a"), true);
  assert.equal(rl.take("a"), false);
  assert.equal(rl.take("b"), true);
  t = 1001;
  assert.equal(rl.take("a"), true);
});
