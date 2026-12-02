import { test } from "node:test";
import assert from "node:assert/strict";

const { normalizeText, chunkText, estimateTokens, CHUNK_SIZE, CHUNK_OVERLAP } = await import("../src/lib/knowledge/text.ts");

test("exports the spec's chunk size and overlap", () => {
  assert.equal(CHUNK_SIZE, 800);
  assert.equal(CHUNK_OVERLAP, 150);
});

test("normalizes whitespace, CRLF, BOM, control chars", () => {
  assert.equal(normalizeText("﻿a \t b\r\n\r\n\r\n\r\nc\u0007 "), "a b\n\nc");
});

test("short text → single chunk index 0", () => {
  assert.deepEqual(chunkText("Hello world."), [{ index: 0, content: "Hello world." }]);
});

test("no chunk exceeds size + overlap cap; indexes are 0..n-1", () => {
  const t = Array.from({ length: 40 }, (_, i) => `Sentence number ${i} talks about venue booking rules.`).join(" ");
  const c = chunkText(t);
  assert.ok(c.length > 1);
  c.forEach((x, i) => {
    assert.equal(x.index, i);
    assert.ok(x.content.length <= 800 + 300, `chunk ${i} is ${x.content.length} chars`);
  });
});

test("consecutive chunks overlap by >=150 chars of whole sentences", () => {
  const t = Array.from({ length: 40 }, (_, i) => `Rule ${i}: guests must confirm by Friday.`).join(" ");
  const [a, b] = chunkText(t);
  const head = b.content.slice(0, 150);
  assert.ok(a.content.includes(head));
  assert.match(b.content, /^Rule \d+:/);
});

test("prefers paragraph boundaries", () => {
  const p = "x".repeat(500);
  const c = chunkText(`${p}\n\n${p}`);
  assert.equal(c[0].content, p);
});

test("splits on Devanagari danda", () => {
  const t = Array.from({ length: 60 }, () => "यह नियम बहुत ज़रूरी है।").join(" ");
  const c = chunkText(t);
  assert.ok(c.length > 1);
  assert.ok(c.every((x) => x.content.length <= 1100));
  assert.ok(c.every((x) => x.content.endsWith("।")), "chunks end on a danda");
});

test("hard-splits a 3000-char line without breaking surrogate pairs", () => {
  const c = chunkText("😀".repeat(1500));
  assert.ok(c.length >= 3);
  c.forEach((x) => {
    assert.ok(!/[\uD800-\uDBFF]$/.test(x.content), "no dangling high surrogate at end");
    assert.ok(!/^[\uDC00-\uDFFF]/.test(x.content), "no dangling low surrogate at start");
  });
});

test("empty / whitespace-only input → []", () => {
  assert.deepEqual(chunkText(normalizeText(" \n\n ")), []);
});

test("every word of the input appears in some chunk", () => {
  const words = Array.from({ length: 600 }, (_, i) => `w${i}`);
  const t = words.join(" ");
  const all = chunkText(t).map((c) => c.content).join(" ");
  for (const w of words) assert.ok(new RegExp(`\\b${w}\\b`).test(all), `${w} missing`);
});

test("estimateTokens ≈ chars/4", () => {
  assert.equal(estimateTokens("abcd"), 1);
  assert.equal(estimateTokens("abcde"), 2);
});
