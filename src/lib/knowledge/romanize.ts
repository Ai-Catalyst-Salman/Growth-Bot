/**
 * Transcripts must be Hinglish in Roman (Latin) script. When a transcriber
 * returns Devanagari or Gujarati script (typically Whisper), this pass has the
 * configured LLM transliterate it — never translate or summarise. Pure: the
 * LLM call is injected; safe on server and client (hasIndicScript).
 */

/** Devanagari (Hindi) + Gujarati blocks. */
const INDIC_SCRIPT = /[ऀ-ॿ઀-૿]/;

export function hasIndicScript(text: string): boolean {
  return INDIC_SCRIPT.test(text);
}

export const ROMANIZE_SYSTEM = [
  "You convert speech transcripts into natural Hinglish written only in Roman (Latin) script.",
  "Rules:",
  '1. Transliterate every Devanagari or Gujarati word into Roman letters as it is pronounced (e.g. "आप कैसे हो" → "aap kaise ho", "કેમ છો" → "kem cho").',
  "2. Do NOT translate: Hindi and Gujarati stay Hindi and Gujarati (just in Roman letters); English words stay in English.",
  "3. Keep every sentence, the word order and the meaning exactly. Never summarise, shorten, add, explain or remove anything.",
  '4. Fix only obvious phonetic misspellings of person names, brands, tools and business terms (e.g. "लिंक्डइन" → "LinkedIn", "बीटूबी" → "B2B", "निशांत जी" → "Nishant ji").',
  "5. Text that is already in Roman script stays exactly as it is. Keep line breaks.",
  'Reply with JSON only: {"text": "<the converted transcript>"}',
].join("\n");

export type Generate = (prompt: { system: string; user: string }) => Promise<string>;

/** Splits at the last space before `max` (or hard-cuts a space-less run); loses no text. */
function hardSplit(s: string, max: number): string[] {
  const out: string[] = [];
  let rest = s;
  while (rest.length > max) {
    const cut = rest.lastIndexOf(" ", max);
    const at = cut > 0 ? cut : max;
    out.push(rest.slice(0, at));
    rest = rest.slice(at).trimStart();
  }
  out.push(rest);
  return out;
}

/** Pieces of at most `max` chars, split on line breaks, then sentence ends, then spaces. */
export function splitForRomanize(text: string, max = 3000): string[] {
  const out: string[] = [];
  let cur = "";
  const push = (piece: string, sep: string) => {
    if (cur && cur.length + sep.length + piece.length > max) {
      out.push(cur);
      cur = piece;
    } else cur = cur ? cur + sep + piece : piece;
  };
  for (const line of text.split("\n")) {
    if (line.length <= max) {
      push(line, "\n");
      continue;
    }
    let first = true;
    for (const sentence of line.split(/(?<=[.!?।])\s+/)) {
      for (const part of hardSplit(sentence, max)) {
        push(part, first ? "\n" : " ");
        first = false;
      }
    }
  }
  if (cur || !out.length) out.push(cur);
  return out;
}

async function romanizePiece(piece: string, generate: Generate): Promise<string> {
  const raw = await generate({ system: ROMANIZE_SYSTEM, user: JSON.stringify({ text: piece }) });
  const parsed = JSON.parse(raw) as { text?: unknown };
  const text = typeof parsed.text === "string" ? parsed.text.trim() : "";
  if (!text) throw new Error("empty romanization");
  if (hasIndicScript(text)) throw new Error("romanization still contains Devanagari/Gujarati script");
  // Transliteration keeps length roughly the same; a big change means it summarised or padded.
  if (text.length < piece.length * 0.5 || text.length > piece.length * 3 + 50) throw new Error("romanization changed the length too much");
  return text;
}

/**
 * Converts only the pieces that contain Devanagari/Gujarati. A piece that fails
 * is kept as-is (the admin can fix it in the review box) and counted in `failed`.
 */
export async function romanizeTranscript(text: string, generate: Generate): Promise<{ text: string; converted: number; failed: number; errors: unknown[] }> {
  if (!hasIndicScript(text)) return { text, converted: 0, failed: 0, errors: [] };
  const pieces = splitForRomanize(text);
  const seps = text.includes("\n") ? "\n" : " ";
  let converted = 0;
  const errors: unknown[] = [];
  const out: string[] = [];
  for (const piece of pieces) {
    if (!hasIndicScript(piece)) {
      out.push(piece);
      continue;
    }
    try {
      out.push(await romanizePiece(piece, generate));
      converted++;
    } catch (err) {
      errors.push(err);
      out.push(piece);
    }
  }
  return { text: out.join(seps), converted, failed: errors.length, errors };
}
