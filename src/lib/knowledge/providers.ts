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

type Common = { fetchImpl?: typeof fetch; sleep?: (ms: number) => Promise<void> };

function l2normalize(v: number[]): number[] {
  const norm = Math.sqrt(v.reduce((s, x) => s + x * x, 0));
  return norm > 0 ? v.map((x) => x / norm) : v;
}

export async function embedBatch(
  texts: string[],
  o: Common & { apiKey: string; model: string; title?: string },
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
        taskType: "RETRIEVAL_DOCUMENT",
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
          signal: AbortSignal.timeout(60_000),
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
      { sleep: o.sleep },
    );
    out.push(...vectors);
  }
  return out;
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
