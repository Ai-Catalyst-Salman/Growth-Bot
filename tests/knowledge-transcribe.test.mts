import { test } from "node:test";
import assert from "node:assert/strict";

/**
 * Voice notes → verbatim transcript as Hinglish in Roman script, never translated.
 * Tier 1: Gemini native audio (gemini-3.8-flash, then gemini-3.5-flash-lite).
 * Tier 2: Groq Whisper on /audio/transcriptions with a Hinglish conditioning prompt.
 * Any Devanagari/Gujarati script left is transliterated by the configured LLM.
 */

const {
  transcribeAudio,
  transcribeAudioGemini,
  transcribeVerbatim,
  GEMINI_TRANSCRIBE_PROMPT,
  WHISPER_HINGLISH_PROMPT,
  GEMINI_INLINE_AUDIO_MAX_BYTES,
} = await import("../src/lib/knowledge/providers.ts");
const { transcribeForReview, UserError } = await import("../src/lib/knowledge/pipeline.ts");
const { hasIndicScript, romanizeTranscript, splitForRomanize, ROMANIZE_SYSTEM } = await import("../src/lib/knowledge/romanize.ts");
import type { KnowledgeDeps } from "../src/lib/knowledge/pipeline.ts";

const noSleep = async () => {};
const wav = Uint8Array.from([...new TextEncoder().encode("RIFF"), 0, 0, 0, 0, ...new TextEncoder().encode("WAVE"), 1, 2, 3]);
const m4a = Uint8Array.from([0, 0, 0, 0x20, ...new TextEncoder().encode("ftypM4A "), 9, 9, 9]);

const GEMINI = "https://generativelanguage.googleapis.com/";
const GEMINI_URL = (model: string) => `${GEMINI}v1beta/models/${model}:generateContent`;
const GROQ_URL = "https://api.groq.com/openai/v1/audio/transcriptions";

const hinglish = "Nishant ji ne bola ki LinkedIn pe B2B leads ke liye criteria clear hona chahiye, Vaishnavi aur Sparsh Friday tak list bhej denge.";
const gujarati = "Aapde Friday sudhi venue confirm karvanu chhe, Sparsh bhai ne kehjo.";
const hindi = "Kal client ke saath meeting hai, budget aur guest list final karni hai.";
const devanagari = "बस एकदम मस्त, आप कैसे हो? निशांत जी, आपने जो लिंक्डइन वाला बोला";
const devanagariRoman = "bas ekdam mast, aap kaise ho? Nishant ji, aapne jo LinkedIn wala bola";
const gujaratiScript = "કેમ છો? સ્પર્શ ભાઈ ને કહેજો";
const gujaratiRoman = "kem cho? Sparsh bhai ne kehjo";

type Call = { url: string; init: RequestInit };
type Handler = (call: Call) => Response | Promise<Response>;

/** Fake fetch routed by provider; any provider without a handler fails the test if called. */
function providers(o: { gemini?: Handler; groq?: Handler }) {
  const calls: Call[] = [];
  const impl = (async (url: string | URL | Request, init: RequestInit = {}) => {
    const call = { url: String(url), init };
    calls.push(call);
    if (call.url.startsWith(GEMINI)) {
      if (!o.gemini) throw new Error("Gemini must not be called");
      return o.gemini(call);
    }
    if (call.url.startsWith("https://api.groq.com/")) {
      if (!o.groq) throw new Error("Groq must not be called");
      return o.groq(call);
    }
    throw new Error(`unexpected URL ${call.url}`);
  }) as typeof fetch;
  return { impl, calls, to: (prefix: string) => calls.filter((c) => c.url.startsWith(prefix)) };
}

const ok = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const geminiText = (text: string, extra: Record<string, unknown> = {}) => () =>
  ok({ candidates: [{ finishReason: "STOP", content: { parts: [{ text }] }, ...extra }] });
const googleError = (status: number, enumStatus: string) => () =>
  ok({ error: { code: status, status: enumStatus, message: "The model is overloaded. key=AIzaSECRETSECRETSECRET" } }, status);
const groqText = (text: string) => () => ok({ text, duration: 6.2, language: "hindi" });
const base = { filename: "a.wav", mime: "audio/wav", sleep: noSleep } as const;

// ------------------------------------------------------------------ Tier 1: Gemini (primary)

test("Gemini: inline audio + strict verbatim, Roman-only instruction; Hinglish returned as spoken", async () => {
  const f = providers({ gemini: geminiText(` ${hinglish} \n`) });
  const out = await transcribeAudioGemini(m4a, { apiKey: "AIzaKEY", mime: "audio/mp4", fetchImpl: f.impl, sleep: noSleep });
  assert.deepEqual(out, { text: hinglish, durationS: null, language: null, model: "gemini-3.8-flash" });

  const [call] = f.calls;
  assert.equal(call.url, GEMINI_URL("gemini-3.8-flash"));
  assert.equal(new Headers(call.init.headers).get("x-goog-api-key"), "AIzaKEY");
  const body = JSON.parse(String(call.init.body));
  const [promptPart, audioPart] = body.contents[0].parts;
  assert.equal(promptPart.text, GEMINI_TRANSCRIBE_PROMPT);
  assert.match(promptPart.text, /verbatim in the exact language\(s\) spoken/);
  assert.match(promptPart.text, /do NOT translate Hindi or Gujarati sentences into English/);
  assert.match(promptPart.text, /do NOT summarize or alter names\/terms/);
  assert.match(promptPart.text, /Use only Roman \(Latin\) letters: never write Devanagari or Gujarati script/);
  assert.equal(audioPart.inlineData.mimeType, "audio/m4a", "m4a is sent with Gemini's audio/m4a type");
  assert.deepEqual(Buffer.from(audioPart.inlineData.data, "base64"), Buffer.from(m4a));
  assert.equal(body.generationConfig.temperature, 0);
});

for (const [lang, text] of [["Hinglish", hinglish], ["Gujarati (Roman)", gujarati], ["Hindi (Roman)", hindi]] as const) {
  test(`Gemini is primary when enabled: ${lang} kept verbatim, Whisper never called`, async () => {
    const f = providers({ gemini: geminiText(text) });
    const out = await transcribeVerbatim(wav, { ...base, geminiKey: "g", groqKey: "q", fetchImpl: f.impl });
    assert.equal(out.text, text);
    assert.equal(out.model, "gemini-3.8-flash");
    assert.equal(f.calls.length, 1);
  });
}

test("Gemini error is logged with Google's status enum + model, never the response body", async () => {
  const f = providers({ gemini: googleError(503, "UNAVAILABLE") });
  await assert.rejects(transcribeAudioGemini(wav, { apiKey: "k", mime: "audio/wav", attempts: 1, fetchImpl: f.impl, sleep: noSleep }), (e: Error) => {
    assert.equal(e.message, "Gemini transcription failed (HTTP 503 UNAVAILABLE, gemini-3.8-flash)");
    assert.ok(!e.message.includes("SECRET") && !e.message.includes("overloaded"));
    return true;
  });
});

test("Gemini 503 on gemini-3.8-flash → retries on gemini-3.5-flash-lite before Whisper", async () => {
  const f = providers({
    gemini: (c) => (c.url.includes("gemini-3.8-flash") ? googleError(503, "UNAVAILABLE")() : geminiText(hinglish)()),
  });
  const seen: [string, string, string][] = [];
  const out = await transcribeVerbatim(wav, {
    ...base,
    geminiKey: "g",
    groqKey: "q",
    attempts: 1,
    fetchImpl: f.impl,
    onFallback: (e, failed, next) => seen.push([(e as Error).message, failed, next]),
  });
  assert.equal(out.model, "gemini-3.5-flash-lite");
  assert.equal(out.text, hinglish);
  assert.deepEqual(seen, [["Gemini transcription failed (HTTP 503 UNAVAILABLE, gemini-3.8-flash)", "gemini-3.8-flash", "gemini-3.5-flash-lite"]]);
  assert.equal(f.to("https://api.groq.com/").length, 0);
});

test("Gemini 429 quota on every Gemini model → Whisper, each step reported", async () => {
  const f = providers({ gemini: googleError(429, "RESOURCE_EXHAUSTED"), groq: groqText(hindi) });
  const seen: string[] = [];
  const out = await transcribeVerbatim(wav, { ...base, geminiKey: "g", groqKey: "q", attempts: 1, fetchImpl: f.impl, onFallback: (_e, a, b) => seen.push(`${a}→${b}`) });
  assert.equal(out.model, "whisper-large-v3");
  assert.deepEqual(seen, ["gemini-3.8-flash→gemini-3.5-flash-lite", "gemini-3.5-flash-lite→whisper-large-v3"]);
  assert.deepEqual(
    f.to(GEMINI).map((c) => c.url),
    [GEMINI_URL("gemini-3.8-flash"), GEMINI_URL("gemini-3.5-flash-lite")],
  );
});

test("a rejected Gemini key skips the second Gemini model and goes straight to Whisper", async () => {
  const f = providers({ gemini: googleError(403, "PERMISSION_DENIED"), groq: groqText(hindi) });
  const out = await transcribeVerbatim(wav, { ...base, geminiKey: "g", groqKey: "q", attempts: 1, fetchImpl: f.impl });
  assert.equal(out.model, "whisper-large-v3");
  assert.equal(f.to(GEMINI).length, 1);
});

test("Gemini tier respects its time budget, then Whisper still runs", async () => {
  // Like real fetch: rejects at once if already aborted, otherwise hangs until the signal fires.
  const hang: Handler = (c) =>
    new Promise((_, reject) => {
      const s = c.init.signal!;
      if (s.aborted) return reject(s.reason);
      s.addEventListener("abort", () => reject(s.reason), { once: true });
    });
  const f = providers({ gemini: hang, groq: groqText(hindi) });
  const out = await transcribeVerbatim(wav, { ...base, geminiKey: "g", groqKey: "q", geminiBudgetMs: 30, fetchImpl: f.impl });
  assert.equal(out.model, "whisper-large-v3");
});

test("Gemini: thinking parts are dropped; a cut-off transcript is an error", async () => {
  const thoughts = providers({
    gemini: () => ok({ candidates: [{ finishReason: "STOP", content: { parts: [{ text: "planning…", thought: true }, { text: hinglish }] } }] }),
  });
  assert.equal((await transcribeAudioGemini(wav, { apiKey: "k", mime: "audio/wav", fetchImpl: thoughts.impl, sleep: noSleep })).text, hinglish);

  const cut = providers({ gemini: geminiText("Nishant ji ne", { finishReason: "MAX_TOKENS" }) });
  await assert.rejects(transcribeAudioGemini(wav, { apiKey: "k", mime: "audio/wav", fetchImpl: cut.impl, sleep: noSleep }), /cut off/);
});

// ------------------------------------------------------------------ Tier 2: Groq Whisper (fallback)

test("Whisper: /audio/transcriptions with the Hinglish prompt, no language, no translation", async () => {
  const f = providers({ groq: groqText(hinglish) });
  const out = await transcribeAudio(wav, { apiKey: "gsk_KEY", filename: "audio.wav", mime: "audio/wav", fetchImpl: f.impl, sleep: noSleep });
  assert.equal(out.text, hinglish);
  assert.equal(out.model, "whisper-large-v3");

  const [{ url, init }] = f.calls;
  assert.equal(url, GROQ_URL);
  assert.ok(!/translations/.test(url), "must never use /audio/translations");
  const form = init.body as FormData;
  assert.equal(form.get("prompt"), WHISPER_HINGLISH_PROMPT);
  assert.match(String(form.get("prompt")), /English me translate mat karo/);
  assert.equal(form.get("model"), "whisper-large-v3");
  assert.equal(form.has("language"), false, "language stays unset so Whisper auto-detects");
  assert.equal(form.has("task"), false);
  assert.deepEqual([...form.keys()].sort(), ["file", "model", "prompt", "response_format", "temperature"]);
  for (const [k, v] of form.entries()) if (typeof v === "string") assert.notEqual(v.toLowerCase(), "en", `${k} must not force English`);
});

test("falls back to Whisper when Gemini is disabled", async () => {
  const f = providers({ groq: groqText(hinglish) });
  const out = await transcribeVerbatim(wav, { ...base, geminiKey: null, groqKey: "q", fetchImpl: f.impl });
  assert.equal(out.model, "whisper-large-v3");
  assert.equal(f.to(GEMINI).length, 0);
  assert.equal((f.to(GROQ_URL)[0].init.body as FormData).get("prompt"), WHISPER_HINGLISH_PROMPT);
});

for (const [why, gemini] of [
  ["returns nothing", geminiText("   ")],
  ["is cut off", geminiText("Nishant ji", { finishReason: "MAX_TOKENS" })],
] as const) {
  test(`falls back to Whisper cleanly when Gemini ${why}`, async () => {
    const f = providers({ gemini, groq: groqText(hindi) });
    const out = await transcribeVerbatim(wav, { ...base, geminiKey: "g", groqKey: "q", attempts: 1, fetchImpl: f.impl });
    assert.equal(out.text, hindi);
    assert.equal(out.model, "whisper-large-v3");
    assert.equal(f.to(GROQ_URL).length, 1);
  });
}

test("audio too large for inline Gemini goes straight to Whisper; without Groq it explains why", async () => {
  const big = new Uint8Array(GEMINI_INLINE_AUDIO_MAX_BYTES + 1);
  const f = providers({ groq: groqText(hinglish) });
  const out = await transcribeVerbatim(big, { ...base, geminiKey: "g", groqKey: "q", fetchImpl: f.impl });
  assert.equal(out.model, "whisper-large-v3");
  assert.equal(f.to(GEMINI).length, 0);
  await assert.rejects(transcribeVerbatim(big, { ...base, geminiKey: "g", groqKey: null, fetchImpl: providers({}).impl }), /over 14 MB need Groq/);
});

test("Gemini failure with Groq off surfaces the Gemini error; neither enabled → turn on Gemini", async () => {
  const f = providers({ gemini: () => ok({}, 401) });
  await assert.rejects(
    transcribeVerbatim(wav, { ...base, geminiKey: "g", groqKey: null, attempts: 1, fetchImpl: f.impl }),
    /Gemini transcription failed \(HTTP 401, gemini-3\.8-flash\)/,
  );
  await assert.rejects(transcribeVerbatim(wav, { ...base, geminiKey: null, groqKey: null, fetchImpl: providers({}).impl }), /Integration "gemini" is disabled/);
});

// ------------------------------------------------------------------ Roman Hinglish normalisation

/** Fake LLM: maps known script sentences to Roman; records every prompt. */
function fakeLlm(map: Record<string, string> = { [devanagari]: devanagariRoman, [gujaratiScript]: gujaratiRoman }) {
  const prompts: { system: string; user: string }[] = [];
  const generate = async (p: { system: string; user: string }) => {
    prompts.push(p);
    const { text } = JSON.parse(p.user) as { text: string };
    let out = text;
    for (const [from, to] of Object.entries(map)) out = out.split(from).join(to);
    return JSON.stringify({ text: out });
  };
  return { generate, prompts };
}

test("hasIndicScript detects Devanagari and Gujarati only", () => {
  assert.equal(hasIndicScript(devanagari), true);
  assert.equal(hasIndicScript(gujaratiScript), true);
  assert.equal(hasIndicScript(hinglish), false);
  assert.equal(hasIndicScript("Café – “quotes” ₹500"), false);
});

test("Roman text skips the LLM entirely", async () => {
  const llm = fakeLlm();
  assert.deepEqual(await romanizeTranscript(hinglish, llm.generate), { text: hinglish, converted: 0, failed: 0, errors: [] });
  assert.equal(llm.prompts.length, 0);
});

test("Devanagari and Gujarati script → Roman Hinglish; Roman lines are not sent to the LLM", async () => {
  const llm = fakeLlm();
  const raw = `${devanagari}\n${hinglish}\n${gujaratiScript}`;
  const r = await romanizeTranscript(raw, llm.generate);
  assert.equal(r.text, `${devanagariRoman}\n${hinglish}\n${gujaratiRoman}`);
  assert.equal(hasIndicScript(r.text), false);
  assert.equal(r.failed, 0);
  assert.equal(llm.prompts[0].system, ROMANIZE_SYSTEM);
  assert.match(ROMANIZE_SYSTEM, /Do NOT translate/);
  assert.match(ROMANIZE_SYSTEM, /Never summarise/);
  assert.match(ROMANIZE_SYSTEM, /English words stay in English/);
});

test("bad LLM output (still Devanagari, summarised, not JSON, error) keeps the original piece", async () => {
  const replies = [
    JSON.stringify({ text: devanagari }),
    JSON.stringify({ text: "short" }),
    "not json",
  ];
  for (const reply of replies) {
    const r = await romanizeTranscript(devanagari, async () => reply);
    assert.deepEqual([r.text, r.converted, r.failed], [devanagari, 0, 1]);
  }
  const r = await romanizeTranscript(devanagari, async () => {
    throw new Error("LLM down");
  });
  assert.deepEqual([r.text, r.failed], [devanagari, 1]);
});

test("splitForRomanize keeps every character, even in very long space-less runs", () => {
  const long = `${"क".repeat(7000)} ${"word ".repeat(1500)}\nline two`;
  const pieces = splitForRomanize(long, 3000);
  assert.ok(pieces.every((p) => p.length <= 3000));
  assert.equal(pieces.join("").replace(/\s/g, ""), long.replace(/\s/g, ""));
});

// ------------------------------------------------------------------ /api/admin/knowledge/transcribe flow

/** Deps where only transcribe + generateText work: any DB/storage call fails the test. */
function transcribeOnlyDeps(transcribe: KnowledgeDeps["transcribe"], generateText: KnowledgeDeps["generateText"] = fakeLlm().generate) {
  return new Proxy({ transcribe, generateText } as KnowledgeDeps, {
    get(target, prop) {
      if (prop === "transcribe" || prop === "generateText" || prop === "then") return Reflect.get(target, prop);
      throw new Error(`raw audio must not be persisted — ${String(prop)} was called`);
    },
  });
}

test("transcribeForReview: Gemini primary, Roman output untouched, nothing saved to storage or DB", async () => {
  const mixed = `${hinglish}\n${gujarati}\nPlease share the deck by EOD.`;
  const f = providers({ gemini: geminiText(mixed) });
  const llm = fakeLlm();
  const deps = transcribeOnlyDeps(
    (bytes, filename, mime) => transcribeVerbatim(bytes, { filename, mime, geminiKey: "g", groqKey: "q", fetchImpl: f.impl, sleep: noSleep }),
    llm.generate,
  );
  const t = await transcribeForReview(deps, "Call 9462477777_261202_174845.m4a", m4a);
  assert.equal(t.text, mixed);
  assert.equal(t.model, "gemini-3.8-flash");
  assert.equal(t.romanized, false);
  assert.equal(llm.prompts.length, 0);
  assert.equal(JSON.parse(String(f.calls[0].init.body)).contents[0].parts[1].inlineData.mimeType, "audio/m4a");
});

test("transcribeForReview: Whisper fallback in Devanagari/Gujarati is normalised to Roman Hinglish", async () => {
  const f = providers({ gemini: googleError(503, "UNAVAILABLE"), groq: groqText(`${devanagari} ${gujaratiScript}`) });
  const deps = transcribeOnlyDeps((bytes, filename, mime) =>
    transcribeVerbatim(bytes, { filename, mime, geminiKey: "g", groqKey: "q", attempts: 1, fetchImpl: f.impl, sleep: noSleep }),
  );
  const t = await transcribeForReview(deps, "Call 9462477777_261202_174845.m4a", m4a);
  assert.equal(t.text, `${devanagariRoman} ${gujaratiRoman}`);
  assert.equal(t.model, "whisper-large-v3");
  assert.equal(t.romanized, true);
  assert.equal(hasIndicScript(t.text), false);
});

test("transcribeForReview: if the LLM can't romanise, the transcript is still returned for manual fixing", async () => {
  const warn = console.warn;
  console.warn = () => {};
  try {
    const deps = transcribeOnlyDeps(
      async () => ({ text: devanagari, durationS: 3, language: "hindi", model: "whisper-large-v3" }),
      async () => {
        throw new Error("LLM disabled");
      },
    );
    const t = await transcribeForReview(deps, "n.wav", wav);
    assert.equal(t.text, devanagari);
    assert.equal(t.romanized, false);
  } finally {
    console.warn = warn;
  }
});

test("transcribeForReview: provider errors stay safe", async () => {
  const denied = transcribeOnlyDeps((bytes, filename, mime) =>
    transcribeVerbatim(bytes, { filename, mime, geminiKey: "g", groqKey: null, attempts: 1, fetchImpl: providers({ gemini: () => ok({}, 403) }).impl, sleep: noSleep }),
  );
  await assert.rejects(transcribeForReview(denied, "note.wav", wav), (e: Error) => e instanceof UserError && /Gemini rejected the API key/.test(e.message));
});
