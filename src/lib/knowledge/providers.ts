import "server-only";
import { HttpError, parseRetryAfter, withRetry } from "./retry.ts";

/**
 * Provider clients for ingestion. Keys are passed in by the caller (decrypted
 * from Supabase); errors carry only a status code + fixed message — provider
 * response bodies are never surfaced, so keys echoed by a provider can't leak.
 */

export const EMBEDDING_DIMS = 768;
export const EMBED_BATCH_SIZE = 100;
export const TRANSCRIPTION_MODEL = "whisper-large-v3";
export const GEMINI_TRANSCRIPTION_MODEL = "gemini-3.8-flash";
/**
 * Tried in order. A 503 (overloaded) / 429 (quota is per model) / timeout on the
 * first moves on to the next Gemini model before falling back to Whisper.
 */
export const GEMINI_TRANSCRIPTION_MODELS = [GEMINI_TRANSCRIPTION_MODEL, "gemini-3.5-flash-lite"] as const;
/** Gemini inline requests are capped at 20 MB total; base64 adds ~33%, so larger audio goes to Whisper. */
export const GEMINI_INLINE_AUDIO_MAX_BYTES = 14 * 1024 * 1024;
/** Total time the Gemini tier may use, leaving room for Whisper inside the route's 300 s. */
export const GEMINI_TIER_BUDGET_MS = 180_000;

export const GEMINI_TRANSCRIBE_PROMPT =
  "Transcribe this audio verbatim in the exact language(s) spoken (Hinglish, Hindi, Gujarati, or English). " +
  "Write Hindi/Hinglish and Gujarati in clean natural Roman script exactly as spoken—do NOT translate Hindi or Gujarati sentences into English, " +
  "and do NOT summarize or alter names/terms. " +
  "Use only Roman (Latin) letters: never write Devanagari or Gujarati script (write “aap kaise ho”, not “आप कैसे हो”; “kem cho”, not “કેમ છો”). " +
  "Keep English words in English exactly as spoken. " +
  "Output only the transcript text: no title, labels, timestamps, notes or commentary.";

/** Whisper conditioning prompt: keeps Hinglish/Hindi as spoken instead of drifting into English. */
export const WHISPER_HINGLISH_PROMPT =
  "Yeh ek Indian business aur team conversation hai jo natural Hinglish, Hindi, Gujarati aur English mix me boli gayi hai. " +
  "Jo words aur sentences jaise bole gaye hain bilkul wahi verbatim likho, English me translate mat karo.";

export type Transcript = { text: string; durationS: number | null; language: string | null; model: string };

type Common = { fetchImpl?: typeof fetch; sleep?: (ms: number) => Promise<void>; timeoutMs?: number; attempts?: number };

function l2normalize(v: number[]): number[] {
  const norm = Math.sqrt(v.reduce((s, x) => s + x * x, 0));
  return norm > 0 ? v.map((x) => x / norm) : v;
}

export async function embedBatch(
  texts: string[],
  o: Common & { apiKey: string; model: string; title?: string; taskType?: "RETRIEVAL_DOCUMENT" | "RETRIEVAL_QUERY" },
): Promise<number[][]> {
  const fetchImpl = o.fetchImpl ?? fetch;
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(o.model)}:batchEmbedContents`;
  const out: number[][] = [];

  for (let i = 0; i < texts.length; i += EMBED_BATCH_SIZE) {
    const batch = texts.slice(i, i + EMBED_BATCH_SIZE);
    const body = JSON.stringify({
      requests: batch.map((text) => ({
        model: `models/${o.model}`,
        content: { parts: [{ text }] },
        taskType: o.taskType ?? "RETRIEVAL_DOCUMENT",
        ...(o.title ? { title: o.title } : {}),
        outputDimensionality: EMBEDDING_DIMS,
      })),
    });

    const vectors = await withRetry(
      async () => {
        const res = await fetchImpl(url, {
          method: "POST",
          headers: { "Content-Type": "application/json", "x-goog-api-key": o.apiKey },
          body,
          signal: AbortSignal.timeout(o.timeoutMs ?? 60_000),
          cache: "no-store",
        });
        if (!res.ok) {
          throw new HttpError(res.status, `Gemini embedding failed (HTTP ${res.status})`, parseRetryAfter(res.headers.get("retry-after")));
        }
        const data = (await res.json()) as { embeddings?: { values?: unknown }[] };
        const embs = data.embeddings ?? [];
        const ok =
          embs.length === batch.length &&
          embs.every((e) => Array.isArray(e.values) && e.values.length === EMBEDDING_DIMS && e.values.every((x) => typeof x === "number"));
        if (!ok) throw new Error("Embedding service returned an unexpected shape");
        return embs.map((e) => l2normalize(e.values as number[]));
      },
      { sleep: o.sleep, attempts: o.attempts },
    );
    out.push(...vectors);
  }
  return out;
}

export const LLM_MAX_OUTPUT_TOKENS = 8192;

export type LlmKind = "gemini" | "groq" | "openai_compatible";

/**
 * Custom providers get no JSON mode (many NIM/OpenRouter models reject
 * response_format), so pull the JSON object out of reasoning tags / code fences.
 */
export function extractJsonObject(text: string): string {
  const t = text.replace(/<think>[\s\S]*?<\/think>/gi, "").trim();
  const start = t.indexOf("{");
  const end = t.lastIndexOf("}");
  return start !== -1 && end > start ? t.slice(start, end + 1) : t;
}

/**
 * One JSON-mode chat call (no tools, no streaming). Returns the model's raw text;
 * the caller validates it. Gemini: JSON mime type, default thinking (Gemini 3.x
 * rejects thinkingBudget 0). Groq: OpenAI-compatible JSON object mode.
 * openai_compatible: POST {baseUrl}/chat/completions, Bearer auth, no redirects.
 */
export async function generateJson(
  prompt: { system: string; user: string },
  o: Common & { provider: LlmKind; model: string; apiKey: string; temperature: number; maxTokens?: number; baseUrl?: string; label?: string },
): Promise<string> {
  const maxTokens = o.maxTokens ?? LLM_MAX_OUTPUT_TOKENS;
  const fetchImpl = o.fetchImpl ?? fetch;
  const gemini = o.provider === "gemini";
  const custom = o.provider === "openai_compatible";
  if (custom && !o.baseUrl) throw new Error("Custom LLM provider has no base URL");
  const name = gemini ? "Gemini" : custom ? (o.label ?? "Custom LLM") : "Groq";
  const url = gemini
    ? `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(o.model)}:generateContent`
    : custom
      ? `${o.baseUrl}/chat/completions`
      : "https://api.groq.com/openai/v1/chat/completions";
  const headers: Record<string, string> = gemini
    ? { "Content-Type": "application/json", "x-goog-api-key": o.apiKey }
    : { "Content-Type": "application/json", Authorization: `Bearer ${o.apiKey}` };
  const body = JSON.stringify(
    gemini
      ? {
          systemInstruction: { parts: [{ text: prompt.system }] },
          contents: [{ role: "user", parts: [{ text: prompt.user }] }],
          generationConfig: {
            temperature: o.temperature,
            maxOutputTokens: maxTokens,
            responseMimeType: "application/json",
          },
        }
      : {
          model: o.model,
          messages: [
            { role: "system", content: prompt.system },
            { role: "user", content: prompt.user },
          ],
          temperature: o.temperature,
          max_tokens: maxTokens,
          ...(custom ? {} : { response_format: { type: "json_object" } }),
        },
  );

  const data = await withRetry(
    async () => {
      const res = await fetchImpl(url, {
        method: "POST",
        headers,
        body,
        signal: AbortSignal.timeout(o.timeoutMs ?? 120_000),
        cache: "no-store",
        redirect: custom ? "manual" : "follow",
      });
      if (!res.ok) throw new HttpError(res.status, `${name} generation failed (HTTP ${res.status})`, parseRetryAfter(res.headers.get("retry-after")));
      return (await res.json()) as {
        candidates?: { content?: { parts?: { text?: unknown }[] } }[];
        choices?: { message?: { content?: unknown } }[];
      };
    },
    { sleep: o.sleep, attempts: o.attempts },
  );

  const text = gemini
    ? (data.candidates?.[0]?.content?.parts ?? []).map((p) => (typeof p.text === "string" ? p.text : "")).join("")
    : typeof data.choices?.[0]?.message?.content === "string"
      ? (data.choices[0].message.content as string)
      : "";
  if (!text.trim()) throw new Error("The model returned an empty answer");
  return custom ? extractJsonObject(text) : text;
}

async function googleErrorStatus(res: Response): Promise<string | null> {
  try {
    const body = (await res.json()) as { error?: { status?: unknown } };
    const s = body.error?.status;
    return typeof s === "string" && /^[A-Z_]{3,40}$/.test(s) ? s : null;
  } catch {
    return null;
  }
}

/** Our audio MIME types → the names Gemini lists for inline audio. */
const GEMINI_AUDIO_MIME: Record<string, string> = { "audio/mpeg": "audio/mp3", "audio/mp4": "audio/m4a" };

/**
 * Primary transcriber: Gemini native audio understanding, inline base64 audio
 * + a strict verbatim instruction (Hinglish/Hindi/Gujarati in Roman script,
 * never translated). Audio over GEMINI_INLINE_AUDIO_MAX_BYTES is not accepted.
 */
export async function transcribeAudioGemini(
  bytes: Uint8Array,
  o: Common & { apiKey: string; mime: string; model?: string; signal?: AbortSignal },
): Promise<Transcript> {
  if (bytes.length > GEMINI_INLINE_AUDIO_MAX_BYTES) throw new Error("Audio is too large for inline Gemini transcription");
  const fetchImpl = o.fetchImpl ?? fetch;
  const model = o.model ?? GEMINI_TRANSCRIPTION_MODEL;
  const body = JSON.stringify({
    contents: [
      {
        role: "user",
        parts: [
          { text: GEMINI_TRANSCRIBE_PROMPT },
          { inlineData: { mimeType: GEMINI_AUDIO_MIME[o.mime] ?? o.mime, data: Buffer.from(bytes).toString("base64") } },
        ],
      },
    ],
    generationConfig: { temperature: 0, maxOutputTokens: 65_536 },
  });

  const data = await withRetry(
    async () => {
      const res = await fetchImpl(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-goog-api-key": o.apiKey },
        body,
        signal: o.signal ? AbortSignal.any([o.signal, AbortSignal.timeout(o.timeoutMs ?? 150_000)]) : AbortSignal.timeout(o.timeoutMs ?? 150_000),
        cache: "no-store",
      });
      if (!res.ok) {
        // Only Google's fixed status enum (e.g. UNAVAILABLE, RESOURCE_EXHAUSTED) is kept — never the body text.
        const reason = await googleErrorStatus(res);
        const retryAfter = parseRetryAfter(res.headers.get("retry-after"));
        throw new HttpError(
          res.status,
          `Gemini transcription failed (HTTP ${res.status}${reason ? ` ${reason}` : ""}, ${model})`,
          retryAfter === undefined ? undefined : Math.min(retryAfter, 5_000),
        );
      }
      return (await res.json()) as { candidates?: { finishReason?: string; content?: { parts?: { text?: unknown; thought?: unknown }[] } }[] };
    },
    { sleep: o.sleep, attempts: o.attempts ?? 2 },
  );

  const cand = data.candidates?.[0];
  if (cand?.finishReason === "MAX_TOKENS") throw new Error("Gemini transcript was cut off");
  const text = (cand?.content?.parts ?? [])
    .filter((p) => p.thought !== true)
    .map((p) => (typeof p.text === "string" ? p.text : ""))
    .join("")
    .trim();
  if (!text) throw new Error("No speech detected in the audio");
  return { text, durationS: null, language: null, model };
}

/**
 * Fallback transcriber: Groq Whisper, verbatim in whatever language(s) were spoken.
 * Always /audio/transcriptions — never /audio/translations — with no `language`
 * field (auto-detect) and a Hinglish conditioning `prompt` so mixed speech is
 * not drifted into English. Guarded by tests/knowledge-transcribe.test.mts.
 */
export async function transcribeAudio(
  bytes: Uint8Array,
  o: Common & { apiKey: string; filename: string; mime: string },
): Promise<Transcript> {
  const fetchImpl = o.fetchImpl ?? fetch;
  const form = new FormData();
  form.append("file", new File([new Uint8Array(bytes)], o.filename, { type: o.mime }));
  form.append("model", TRANSCRIPTION_MODEL);
  form.append("prompt", WHISPER_HINGLISH_PROMPT);
  form.append("response_format", "verbose_json");
  form.append("temperature", "0");

  const data = await withRetry(
    async () => {
      const res = await fetchImpl("https://api.groq.com/openai/v1/audio/transcriptions", {
        method: "POST",
        headers: { Authorization: `Bearer ${o.apiKey}` },
        body: form,
        signal: AbortSignal.timeout(120_000),
        cache: "no-store",
      });
      if (!res.ok) {
        throw new HttpError(res.status, `Groq transcription failed (HTTP ${res.status})`, parseRetryAfter(res.headers.get("retry-after")));
      }
      return (await res.json()) as { text?: unknown; duration?: unknown; language?: unknown };
    },
    { sleep: o.sleep },
  );

  const text = typeof data.text === "string" ? data.text.trim() : "";
  if (!text) throw new Error("No speech detected in the audio");
  return {
    text,
    durationS: typeof data.duration === "number" ? data.duration : null,
    language: typeof data.language === "string" ? data.language : null,
    model: TRANSCRIPTION_MODEL,
  };
}

/**
 * Two-tier transcription: Gemini (when enabled and the audio fits inline) →
 * Groq Whisper fallback (when enabled). A null key means the integration is off.
 */
export async function transcribeVerbatim(
  bytes: Uint8Array,
  o: Common & {
    filename: string;
    mime: string;
    geminiKey: string | null;
    groqKey: string | null;
    /** Called for every Gemini model that fails, with what is tried next. */
    onFallback?: (err: unknown, failed: string, next: string) => void;
    geminiBudgetMs?: number;
  },
): Promise<Transcript> {
  const { geminiKey, groqKey, onFallback, geminiBudgetMs, ...common } = o;
  if (geminiKey && bytes.length <= GEMINI_INLINE_AUDIO_MAX_BYTES) {
    const deadline = AbortSignal.timeout(geminiBudgetMs ?? GEMINI_TIER_BUDGET_MS);
    for (const [i, model] of GEMINI_TRANSCRIPTION_MODELS.entries()) {
      const next = GEMINI_TRANSCRIPTION_MODELS[i + 1] ?? (groqKey ? TRANSCRIPTION_MODEL : null);
      try {
        if (deadline.aborted) throw new Error("Gemini time budget used up");
        return await transcribeAudioGemini(bytes, { ...common, apiKey: geminiKey, model, signal: deadline });
      } catch (err) {
        // A rejected key is the same for every Gemini model — skip straight to Whisper.
        const keyRejected = err instanceof HttpError && (err.status === 401 || err.status === 403);
        const then = keyRejected ? (groqKey ? TRANSCRIPTION_MODEL : null) : next;
        if (!then) throw err;
        onFallback?.(err, model, then);
        if (keyRejected) break;
      }
    }
  }
  if (groqKey) return transcribeAudio(bytes, { ...common, apiKey: groqKey });
  if (geminiKey) throw new Error("Voice notes over 14 MB need Groq — turn it on in Settings & Integrations");
  throw new Error('Integration "gemini" is disabled');
}
