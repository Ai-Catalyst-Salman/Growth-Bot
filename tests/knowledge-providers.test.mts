import { test } from "node:test";
import assert from "node:assert/strict";

const { withRetry, HttpError } = await import("../src/lib/knowledge/retry.ts");
const { embedBatch, transcribeAudio } = await import("../src/lib/knowledge/providers.ts");

const noSleep = async () => {};

type Call = { url: string; init: RequestInit };

function fakeFetch(handler: (call: Call, n: number) => Response | Promise<Response>) {
  const calls: Call[] = [];
  const impl = (async (url: string | URL, init: RequestInit = {}) => {
    const call = { url: String(url), init };
    calls.push(call);
    return handler(call, calls.length);
  }) as typeof fetch;
  return { impl, calls };
}

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });

const vec = (seed: number, dims = 768) => Array.from({ length: dims }, (_, i) => ((i % 7) + seed) / 10);

function geminiOk(call: Call) {
  const body = JSON.parse(String(call.init.body)) as { requests: { content: { parts: { text: string }[] } }[] };
  return json({ embeddings: body.requests.map((r) => ({ values: vec(Number(r.content.parts[0].text.replace(/\D/g, "")) || 1) })) });
}

// ---------------------------------------------------------------------------- withRetry

test("withRetry retries 429 then succeeds; honours retryAfterMs", async () => {
  const sleeps: number[] = [];
  let n = 0;
  const out = await withRetry(
    async () => {
      if (++n === 1) throw new HttpError(429, "rate limited", 2000);
      return "ok";
    },
    { sleep: async (ms) => void sleeps.push(ms) },
  );
  assert.equal(out, "ok");
  assert.equal(n, 2);
  assert.deepEqual(sleeps, [2000]);
});

test("withRetry does not retry 400", async () => {
  let n = 0;
  await assert.rejects(
    withRetry(
      async () => {
        n++;
        throw new HttpError(400, "bad request");
      },
      { sleep: noSleep },
    ),
    /bad request/,
  );
  assert.equal(n, 1);
});

test("withRetry retries network errors and gives up after 5 attempts", async () => {
  let n = 0;
  await assert.rejects(
    withRetry(
      async () => {
        n++;
        throw new TypeError("fetch failed");
      },
      { sleep: noSleep },
    ),
    /fetch failed/,
  );
  assert.equal(n, 5);
});

test("withRetry backoff is exponential with jitter and capped", async () => {
  const sleeps: number[] = [];
  await assert.rejects(
    withRetry(
      async () => {
        throw new HttpError(503, "down");
      },
      { attempts: 4, baseMs: 1000, maxMs: 3000, sleep: async (ms) => void sleeps.push(ms) },
    ),
  );
  assert.equal(sleeps.length, 3);
  assert.ok(sleeps[0] >= 800 && sleeps[0] <= 1200, `first wait ${sleeps[0]}`);
  assert.ok(sleeps[1] >= 1600 && sleeps[1] <= 2400, `second wait ${sleeps[1]}`);
  assert.ok(sleeps[2] <= 3000 * 1.2, `third wait ${sleeps[2]} capped`);
});

// ---------------------------------------------------------------------------- embedBatch

test("embedBatch splits 250 texts into 3 calls of 100/100/50 and preserves order", async () => {
  const f = fakeFetch(geminiOk);
  const texts = Array.from({ length: 250 }, (_, i) => `t${i + 1}`);
  const out = await embedBatch(texts, { apiKey: "k", model: "gemini-embedding-001", fetchImpl: f.impl, sleep: noSleep });
  assert.equal(f.calls.length, 3);
  const sizes = f.calls.map((c) => JSON.parse(String(c.init.body)).requests.length);
  assert.deepEqual(sizes, [100, 100, 50]);
  assert.equal(out.length, 250);
  // vector for text "t3" was built from seed 3 → after normalisation still distinct from seed 4
  assert.notDeepEqual(out[2], out[3]);
});

test("embedBatch sends outputDimensionality 768 and taskType RETRIEVAL_DOCUMENT", async () => {
  const f = fakeFetch(geminiOk);
  await embedBatch(["hello"], { apiKey: "AIzaKEY", model: "gemini-embedding-001", title: "SOP", fetchImpl: f.impl, sleep: noSleep });
  const call = f.calls[0];
  assert.equal(call.url, "https://generativelanguage.googleapis.com/v1beta/models/gemini-embedding-001:batchEmbedContents");
  assert.equal(new Headers(call.init.headers).get("x-goog-api-key"), "AIzaKEY");
  const req = JSON.parse(String(call.init.body)).requests[0];
  assert.equal(req.model, "models/gemini-embedding-001");
  assert.equal(req.outputDimensionality, 768);
  assert.equal(req.taskType, "RETRIEVAL_DOCUMENT");
  assert.equal(req.title, "SOP");
  assert.deepEqual(req.content, { parts: [{ text: "hello" }] });
});

test("embedBatch rejects a 3072-dim response", async () => {
  const f = fakeFetch(() => json({ embeddings: [{ values: vec(1, 3072) }] }));
  await assert.rejects(
    embedBatch(["x"], { apiKey: "k", model: "m", fetchImpl: f.impl, sleep: noSleep }),
    /unexpected shape/,
  );
});

test("embedBatch rejects a count mismatch", async () => {
  const f = fakeFetch(() => json({ embeddings: [{ values: vec(1) }] }));
  await assert.rejects(embedBatch(["a", "b"], { apiKey: "k", model: "m", fetchImpl: f.impl, sleep: noSleep }), /unexpected shape/);
});

test("embedBatch output vectors have L2 norm ≈ 1", async () => {
  const f = fakeFetch(geminiOk);
  const [v] = await embedBatch(["t5"], { apiKey: "k", model: "m", fetchImpl: f.impl, sleep: noSleep });
  const norm = Math.sqrt(v.reduce((s, x) => s + x * x, 0));
  assert.ok(Math.abs(norm - 1) < 1e-9, `norm ${norm}`);
});

test("embedBatch retries a 429 using Retry-After seconds", async () => {
  const sleeps: number[] = [];
  const f = fakeFetch((call, n) => (n === 1 ? json({ error: { message: "quota" } }, 429, { "retry-after": "3" }) : geminiOk(call)));
  await embedBatch(["a"], { apiKey: "k", model: "m", fetchImpl: f.impl, sleep: async (ms) => void sleeps.push(ms) });
  assert.equal(f.calls.length, 2);
  assert.deepEqual(sleeps, [3000]);
});

test("embedBatch error carries status but never the response body", async () => {
  const f = fakeFetch(() => json({ error: { message: "API key AIzaSECRET not valid" } }, 400));
  await assert.rejects(embedBatch(["a"], { apiKey: "AIzaSECRET", model: "m", fetchImpl: f.impl, sleep: noSleep }), (err: Error) => {
    assert.ok(err instanceof HttpError);
    assert.equal((err as InstanceType<typeof HttpError>).status, 400);
    assert.equal(err.message, "Gemini embedding failed (HTTP 400)");
    assert.ok(!err.message.includes("AIzaSECRET"));
    return true;
  });
});

// ---------------------------------------------------------------------------- transcribeAudio

test("transcribeAudio posts model whisper-large-v3 and returns text/duration/language/model", async () => {
  const f = fakeFetch(() => json({ text: " Namaste, venue Friday tak confirm karo. ", duration: 12.4, language: "hindi" }));
  const out = await transcribeAudio(new Uint8Array([1, 2, 3]), {
    apiKey: "gsk_KEY",
    filename: "note.m4a",
    mime: "audio/mp4",
    fetchImpl: f.impl,
    sleep: noSleep,
  });
  assert.deepEqual(out, { text: "Namaste, venue Friday tak confirm karo.", durationS: 12.4, language: "hindi", model: "whisper-large-v3" });
  const call = f.calls[0];
  assert.equal(call.url, "https://api.groq.com/openai/v1/audio/transcriptions");
  assert.equal(new Headers(call.init.headers).get("authorization"), "Bearer gsk_KEY");
  const form = call.init.body as FormData;
  assert.equal(form.get("model"), "whisper-large-v3");
  assert.equal(form.get("response_format"), "verbose_json");
  assert.equal(form.get("temperature"), "0");
  const file = form.get("file") as File;
  assert.equal(file.name, "note.m4a");
  assert.equal(file.type, "audio/mp4");
});

test("transcribeAudio with no speech → friendly error", async () => {
  const f = fakeFetch(() => json({ text: "   ", duration: 3 }));
  await assert.rejects(
    transcribeAudio(new Uint8Array([1]), { apiKey: "k", filename: "a.mp3", mime: "audio/mpeg", fetchImpl: f.impl, sleep: noSleep }),
    /No speech detected/,
  );
});

test("transcribeAudio error message never contains the API key or response body", async () => {
  const f = fakeFetch(() => json({ error: { message: "Invalid API Key gsk_SECRET123" } }, 401));
  await assert.rejects(
    transcribeAudio(new Uint8Array([1]), { apiKey: "gsk_SECRET123", filename: "a.mp3", mime: "audio/mpeg", fetchImpl: f.impl, sleep: noSleep }),
    (err: Error) => {
      assert.equal(err.message, "Groq transcription failed (HTTP 401)");
      assert.ok(!err.message.includes("SECRET"));
      return true;
    },
  );
});
