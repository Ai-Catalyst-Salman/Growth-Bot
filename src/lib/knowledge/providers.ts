import "server-only";
import { HttpError, parseRetryAfter, withRetry } from "./retry.ts";

/**
 * Provider clients for ingestion. Keys are passed in by the caller (decrypted
 * from Supabase); errors carry only a status code + fixed message — provider
 * response bodies are never surfaced, so keys echoed by a provider can't leak.
 */

export const EMBEDDING_DIMS = 768;
export const EMBED_BATCH_SIZE = 100;
export const TRANSCRIPTION_MODEL = "whisper-large-v3-turbo";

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

export async function transcribeAudio(
  bytes: Uint8Array,
  o: Common & { apiKey: string; filename: string; mime: string },
): Promise<{ text: string; durationS: number | null; language: string | null }> {
  const fetchImpl = o.fetchImpl ?? fetch;
  const form = new FormData();
  form.append("file", new File([new Uint8Array(bytes)], o.filename, { type: o.mime }));
  form.append("model", TRANSCRIPTION_MODEL);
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
  };
}
