import { adminRoute, json } from "@/lib/api";
import { createKnowledgeDeps } from "@/lib/knowledge/deps";
import { UserError, transcribeForReview } from "@/lib/knowledge/pipeline";
import { LIMITS } from "@/lib/knowledge/schema";

export const maxDuration = 300;

/** Multipart overhead allowance on top of the largest audio file we accept. */
const MAX_BODY_BYTES = LIMITS.audioBytes + 1024 * 1024;

/**
 * POST multipart { file } → 200 { text, duration_s, language, model }.
 * Gemini verbatim transcription first, Groq Whisper (Hinglish prompt) as fallback;
 * any Devanagari/Gujarati script is transliterated to Roman Hinglish.
 * Transcribe only: the audio is never stored and no source row is created —
 * the admin edits the transcript and saves it via /upload as a .txt source.
 */
export const POST = adminRoute(async (req) => {
  const length = Number(req.headers.get("content-length") ?? 0);
  if (length > MAX_BODY_BYTES) return json({ ok: false, error: "Voice notes must be 25 MB or smaller" }, 413);

  const form = await req.formData().catch(() => {
    throw new UserError("Invalid upload — send multipart/form-data");
  });
  const file = form.get("file");
  if (!(file instanceof File)) throw new UserError("Choose an audio file to transcribe");
  if (file.size > LIMITS.audioBytes) throw new UserError("Voice notes must be 25 MB or smaller");

  const t = await transcribeForReview(createKnowledgeDeps(), file.name, new Uint8Array(await file.arrayBuffer()));
  return json({ ok: true, data: { text: t.text, duration_s: t.durationS, language: t.language, model: t.model, romanized: t.romanized } });
});
