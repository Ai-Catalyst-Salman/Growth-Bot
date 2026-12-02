// Run with: npm test  (node --test with the react-server condition so "server-only" resolves)
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";

process.env.APP_ENCRYPTION_KEY = randomBytes(32).toString("base64");

const { encryptString, decryptString, encryptJson, decryptJson, maskSecret } = await import("../src/lib/crypto.ts");

test("round-trips strings and JSON", () => {
  const ct = encryptString("xoxb-secret-token");
  assert.match(ct, /^v1:[\w-]+:[\w-]+:[\w-]+$/);
  assert.equal(decryptString(ct), "xoxb-secret-token");

  const obj = { bot_token: "xoxb-1", signing_secret: "abc" };
  assert.deepEqual(decryptJson(encryptJson(obj, "integration:1"), "integration:1"), obj);
});

test("uses a fresh IV every time", () => {
  assert.notEqual(encryptString("same"), encryptString("same"));
});

test("rejects tampered ciphertext", () => {
  const [v, iv, tag, ct] = encryptString("hello world").split(":");
  const buf = Buffer.from(ct, "base64url");
  buf[0] ^= 0xff;
  assert.throws(() => decryptString([v, iv, tag, buf.toString("base64url")].join(":")), /Decryption failed/);
});

test("rejects ciphertext moved to another row (AAD mismatch)", () => {
  const ct = encryptJson({ api_key: "k" }, "integration:a");
  assert.throws(() => decryptJson(ct, "integration:b"), /Decryption failed/);
});

test("masks secrets", () => {
  assert.equal(maskSecret("gsk_abcdefghijklmnop1234"), "gsk_••••••••1234");
  assert.equal(maskSecret("short"), "••••••");
});
