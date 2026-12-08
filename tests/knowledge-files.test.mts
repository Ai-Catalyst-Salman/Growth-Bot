import { test } from "node:test";
import assert from "node:assert/strict";

const { sha256Hex, sanitizeFilename, validateTextFile, validateAudioFile, storagePathFor } = await import(
  "../src/lib/knowledge/files.ts"
);
const { pasteSchema, uploadMetaSchema, SOURCE_TAGS, LIMITS, AUDIO_EXTS } = await import("../src/lib/knowledge/schema.ts");

const enc = (s: string) => new TextEncoder().encode(s);

test("schema constants match the spec", () => {
  assert.deepEqual([...SOURCE_TAGS], ["whatsapp", "slack", "granola", "sop", "email", "meeting", "other"]);
  assert.deepEqual([...AUDIO_EXTS], ["mp3", "wav", "m4a", "webm", "ogg"]);
  assert.deepEqual(LIMITS, { textChars: 200_000, textFileBytes: 2_097_152, audioBytes: 26_214_400, title: 160 });
});

test("pasteSchema trims title and rejects unknown tags / oversize text", () => {
  assert.equal(pasteSchema.parse({ title: "  SOP  ", source_tag: "sop", text: "x" }).title, "SOP");
  assert.equal(pasteSchema.safeParse({ title: "a", source_tag: "tiktok", text: "x" }).success, false);
  assert.equal(pasteSchema.safeParse({ title: "a", source_tag: "sop", text: "x".repeat(200_001) }).success, false);
  assert.equal(pasteSchema.safeParse({ title: "", source_tag: "sop", text: "x" }).success, false);
});

test("uploadMetaSchema accepts optional title; audio uploads are never accepted for storage", () => {
  assert.equal(uploadMetaSchema.safeParse({ kind: "text_file", source_tag: "meeting" }).success, true);
  assert.equal(uploadMetaSchema.safeParse({ kind: "voice_note", source_tag: "meeting" }).success, false);
  assert.equal(uploadMetaSchema.safeParse({ kind: "pdf", source_tag: "meeting" }).success, false);
});

test("sanitizeFilename strips traversal and junk", () => {
  assert.equal(sanitizeFilename("../../etc/passwd"), "passwd");
  assert.equal(sanitizeFilename("C:\\Users\\a\\..\\note<1>.txt"), "note1.txt");
  assert.equal(sanitizeFilename("...hidden"), "hidden");
  assert.equal(sanitizeFilename(""), "untitled");
  assert.equal(sanitizeFilename("a\u0000b\u001f.txt"), "ab.txt");
  assert.ok(sanitizeFilename("x".repeat(300) + ".txt").length <= 120);
});

test("validateTextFile accepts UTF-8 Hinglish", () => {
  const r = validateTextFile("a.TXT", enc("Namaste 🙏 यह test है"));
  assert.ok(r.ok && r.text.includes("यह"));
});

test("validateTextFile rejects wrong ext, empty, oversize, binary, invalid UTF-8", () => {
  assert.equal(validateTextFile("a.md", enc("x")).ok, false);
  assert.equal(validateTextFile("a.txt", new Uint8Array()).ok, false);
  assert.equal(validateTextFile("a.txt", new Uint8Array(2_097_153).fill(0x61)).ok, false);
  assert.equal(validateTextFile("a.txt", Uint8Array.from([0x4d, 0x5a, 0x90, 0])).ok, false); // MZ (.exe)
  assert.equal(validateTextFile("a.txt", enc("%PDF-1.7 hello")).ok, false);
  assert.equal(validateTextFile("a.txt", Uint8Array.from([0xff, 0xfe, 0x41, 0x00])).ok, false); // UTF-16
  assert.equal(validateTextFile("a.txt", enc("ok\u0000bad")).ok, false);
  assert.equal(validateTextFile("a.txt.exe", enc("x")).ok, false);
});

test("validateAudioFile checks magic bytes against extension", () => {
  const wav = Uint8Array.from([...enc("RIFF"), 0, 0, 0, 0, ...enc("WAVE")]);
  assert.deepEqual(validateAudioFile("v.wav", wav), { ok: true, ext: "wav", mime: "audio/wav" });
  assert.equal(validateAudioFile("v.mp3", wav).ok, false); // renamed file
  assert.equal(validateAudioFile("v.flac", wav).ok, false); // ext not allowed
  assert.equal(validateAudioFile("v.ogg", enc("OggS....")).ok, true);
  assert.equal(validateAudioFile("v.m4a", Uint8Array.from([0, 0, 0, 0x20, ...enc("ftypM4A ")])).ok, true);
  assert.equal(validateAudioFile("v.webm", Uint8Array.from([0x1a, 0x45, 0xdf, 0xa3, 0, 0])).ok, true);
  assert.equal(validateAudioFile("v.mp3", enc("ID3\u0004\u0000")).ok, true);
  assert.equal(validateAudioFile("v.mp3", Uint8Array.from([0xff, 0xfb, 0x90, 0x00])).ok, true);
  assert.equal(validateAudioFile("v.mp3", enc("%PDF-1.7")).ok, false);
  assert.equal(validateAudioFile("v.mp3", new Uint8Array()).ok, false);
  assert.equal(validateAudioFile("v.wav", new Uint8Array(26_214_401)).ok, false);
});

test("storagePathFor never uses user input", () => {
  const id = "3f1c2b9e-1111-4222-8333-944455556666";
  assert.equal(storagePathFor("voice_note", id, "m4a", new Date("2026-12-02T12:00:00Z")), `voice_note/2026/12/${id}.m4a`);
  assert.throws(() => storagePathFor("voice_note", "../x", "m4a"));
  assert.throws(() => storagePathFor("text_file", id, "../txt"));
});

test("sha256Hex is stable for strings and bytes", () => {
  const h = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";
  assert.equal(sha256Hex("abc"), h);
  assert.equal(sha256Hex(enc("abc")), h);
});
