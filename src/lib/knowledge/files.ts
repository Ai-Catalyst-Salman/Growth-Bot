import "server-only";
import { createHash } from "node:crypto";
import { AUDIO_EXTS, LIMITS, type AudioExt } from "./schema.ts";

/**
 * Upload hardening: content-based validation (magic bytes / strict UTF-8),
 * filename sanitisation and storage paths that never contain user input.
 */

export function sha256Hex(data: string | Uint8Array): string {
  return createHash("sha256").update(data).digest("hex");
}

export function sanitizeFilename(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? "";
  const cleaned = base
    .normalize("NFC")
    .replace(/[\u0000-\u001F\u007F<>:"|?*]/g, "")
    .replace(/\s+/g, " ")
    .replace(/^[.\s]+/, "")
    .trim()
    .slice(0, 120)
    .trim();
  return cleaned || "untitled";
}

function extOf(name: string): string {
  const base = sanitizeFilename(name);
  const i = base.lastIndexOf(".");
  return i > 0 ? base.slice(i + 1).toLowerCase() : "";
}

function startsWith(bytes: Uint8Array, sig: number[] | string, offset = 0): boolean {
  const arr = typeof sig === "string" ? Array.from(sig, (c) => c.charCodeAt(0)) : sig;
  if (bytes.length < offset + arr.length) return false;
  return arr.every((b, i) => bytes[offset + i] === b);
}

const BINARY_MAGIC: (number[] | string)[] = ["MZ", "%PDF", [0x50, 0x4b, 0x03, 0x04], [0x7f, 0x45, 0x4c, 0x46]];

export function validateTextFile(name: string, bytes: Uint8Array): { ok: true; text: string } | { ok: false; error: string } {
  if (extOf(name) !== "txt") return { ok: false, error: "Only .txt files are accepted" };
  if (bytes.length === 0) return { ok: false, error: "The file is empty" };
  if (bytes.length > LIMITS.textFileBytes) return { ok: false, error: "Text files must be 2 MB or smaller" };
  if (BINARY_MAGIC.some((sig) => startsWith(bytes, sig))) {
    return { ok: false, error: "This isn't a plain-text file (it looks like a binary/PDF/zip file renamed to .txt)" };
  }
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return { ok: false, error: "The file isn't valid UTF-8 text — re-save it as UTF-8 and try again" };
  }
  if (text.includes("\u0000")) return { ok: false, error: "The file contains binary data" };
  return { ok: true, text };
}

const AUDIO_MIME: Record<AudioExt, string> = {
  mp3: "audio/mpeg",
  wav: "audio/wav",
  m4a: "audio/mp4",
  webm: "audio/webm",
  ogg: "audio/ogg",
};

function audioMagicMatches(ext: AudioExt, b: Uint8Array): boolean {
  switch (ext) {
    case "mp3":
      return startsWith(b, "ID3") || (b.length >= 2 && b[0] === 0xff && (b[1] & 0xe0) === 0xe0);
    case "wav":
      return startsWith(b, "RIFF") && startsWith(b, "WAVE", 8);
    case "m4a":
      return startsWith(b, "ftyp", 4);
    case "webm":
      return startsWith(b, [0x1a, 0x45, 0xdf, 0xa3]);
    case "ogg":
      return startsWith(b, "OggS");
  }
}

export function validateAudioFile(
  name: string,
  bytes: Uint8Array,
): { ok: true; ext: AudioExt; mime: string } | { ok: false; error: string } {
  const ext = extOf(name) as AudioExt;
  if (!(AUDIO_EXTS as readonly string[]).includes(ext)) {
    return { ok: false, error: `Voice notes must be ${AUDIO_EXTS.map((e) => `.${e}`).join(", ")}` };
  }
  if (bytes.length === 0) return { ok: false, error: "The file is empty" };
  if (bytes.length > LIMITS.audioBytes) return { ok: false, error: "Voice notes must be 25 MB or smaller" };
  if (!audioMagicMatches(ext, bytes)) {
    return { ok: false, error: `This file's contents don't match a .${ext} audio file` };
  }
  return { ok: true, ext, mime: AUDIO_MIME[ext] };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function storagePathFor(sourceType: "text_file" | "voice_note", id: string, ext: string, now = new Date()): string {
  if (!UUID.test(id)) throw new Error("storagePathFor: id must be a uuid");
  if (!/^[a-z0-9]{2,4}$/.test(ext)) throw new Error("storagePathFor: invalid extension");
  const yyyy = now.getUTCFullYear();
  const mm = String(now.getUTCMonth() + 1).padStart(2, "0");
  return `${sourceType}/${yyyy}/${mm}/${id}.${ext}`;
}
