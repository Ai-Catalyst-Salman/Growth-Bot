/**
 * Text normalisation + paragraph/sentence-aware overlapping chunker.
 * Pure functions (no I/O) — safe on server and client, unit-tested in tests/knowledge-text.test.mts.
 */

export const CHUNK_SIZE = 800;
export const CHUNK_OVERLAP = 150;

export type TextChunk = { index: number; content: string };

/** A piece of text plus the separator that joins it to the piece before it. */
type Segment = { text: string; join: string };

const CONTROL_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;
const SENTENCE_END = /(?<=[.!?।])\s+/;

export function normalizeText(raw: string): string {
  return raw
    .normalize("NFC")
    .replace(/^﻿/, "")
    .replace(/\r\n?/g, "\n")
    .replace(CONTROL_CHARS, "")
    .replace(/[\t  ]+/g, " ")
    .split("\n")
    .map((line) => line.trim())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function estimateTokens(s: string): number {
  return Math.ceil(s.length / 4);
}

/**
 * Splits `s` into pieces of at most `size` UTF-16 units, cutting at the last
 * whitespace when possible and never inside a surrogate pair.
 */
function hardSplit(s: string, size: number, firstJoin: string): Segment[] {
  const out: Segment[] = [];
  const cps = Array.from(s);
  let join = firstJoin;
  let start = 0;
  while (start < cps.length) {
    let len = 0;
    let end = start;
    while (end < cps.length && len + cps[end].length <= size) len += cps[end++].length;
    if (end >= cps.length) {
      out.push({ text: cps.slice(start).join(""), join });
      break;
    }
    let cut = -1;
    for (let i = end - 1; i > start; i--) {
      if (/\s/.test(cps[i])) {
        cut = i;
        break;
      }
    }
    if (cut > start) {
      out.push({ text: cps.slice(start, cut).join(""), join });
      start = cut + 1;
      join = " ";
    } else {
      out.push({ text: cps.slice(start, end).join(""), join });
      start = end;
      join = "";
    }
  }
  return out;
}

function toSegments(text: string, size: number): Segment[] {
  const segs: Segment[] = [];
  for (const para of text.split(/\n{2,}/)) {
    const p = para.trim();
    if (!p) continue;
    if (p.length <= size) {
      segs.push({ text: p, join: "\n\n" });
      continue;
    }
    let first = true;
    for (const sentence of p.split(SENTENCE_END)) {
      if (!sentence) continue;
      const join = first ? "\n\n" : " ";
      first = false;
      if (sentence.length <= size) segs.push({ text: sentence, join });
      else segs.push(...hardSplit(sentence, size, join));
    }
  }
  return segs;
}

function joinSegments(segs: Segment[]): string {
  return segs.map((s, i) => (i === 0 ? s.text : s.join + s.text)).join("");
}

/**
 * The tail of the previous chunk carried into the next one: the fewest whole
 * trailing segments reaching `overlap` chars, else trailing words; capped at
 * 2 × overlap. Returns [] when no clean boundary fits.
 */
function overlapTail(segs: Segment[], overlap: number): Segment[] {
  if (overlap <= 0) return [];
  const cap = overlap * 2;
  for (let k = segs.length - 1; k >= 0; k--) {
    const tail = segs.slice(k);
    const len = joinSegments(tail).length;
    if (len >= overlap) {
      if (len <= cap && k > 0) return tail;
      break;
    }
  }
  const words = joinSegments(segs).split(/\s+/);
  const picked: string[] = [];
  let len = 0;
  for (let i = words.length - 1; i > 0 && len < overlap; i--) {
    len += words[i].length + (picked.length ? 1 : 0);
    picked.unshift(words[i]);
  }
  if (len < overlap || len > cap) return [];
  return [{ text: picked.join(" "), join: "" }];
}

export function chunkText(text: string, opts: { size?: number; overlap?: number } = {}): TextChunk[] {
  const size = opts.size ?? CHUNK_SIZE;
  const overlap = opts.overlap ?? CHUNK_OVERLAP;
  const chunks: TextChunk[] = [];

  let current: Segment[] = [];
  let hasNew = false;

  for (const seg of toSegments(text, size)) {
    const candidate = current.length ? joinSegments([...current, seg]) : seg.text;
    if (!current.length || candidate.length <= size) {
      current.push(seg);
      hasNew = true;
      continue;
    }
    chunks.push({ index: chunks.length, content: joinSegments(current) });
    current = [...overlapTail(current, overlap), seg];
    hasNew = true;
  }
  if (current.length && hasNew) chunks.push({ index: chunks.length, content: joinSegments(current) });
  return chunks;
}
