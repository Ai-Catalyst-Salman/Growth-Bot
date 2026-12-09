import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";

test("every icon path in layout metadata and LogoMark exists under public/", () => {
  const sources = readFileSync("src/app/layout.tsx", "utf8") + readFileSync("src/components/ui.tsx", "utf8");
  const paths = [...sources.matchAll(/"(\/[\w\-/]+\.(?:png|ico))"/g)].map((m) => m[1]);
  assert.ok(paths.includes("/favicon.ico") && paths.includes("/apple-icon.png") && paths.includes("/images/growth-bot-avatar.png"));
  for (const p of paths) assert.ok(existsSync(`public${p}`), `missing public${p}`);
});

test("no app/favicon.ico shadows the public favicon", () => {
  assert.equal(existsSync("src/app/favicon.ico"), false);
});

test("favicon.ico is a real ICO with 16/32/48 entries", () => {
  const ico = readFileSync("public/favicon.ico");
  assert.equal(ico.readUInt16LE(2), 1);
  assert.deepEqual([0, 1, 2].map((i) => ico.readUInt8(6 + 16 * i)), [16, 32, 48]);
});
