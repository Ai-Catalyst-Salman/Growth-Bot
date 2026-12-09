import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";

test("every icon path in layout metadata and LogoMark exists under public/", () => {
  const sources = readFileSync("src/app/layout.tsx", "utf8") + readFileSync("src/components/ui.tsx", "utf8");
  const paths = [...sources.matchAll(/"(\/[\w\-/]+\.(?:png|ico))(?:\?v=\d+)?"/g)].map((m) => m[1]);
  assert.ok(paths.includes("/images/growth-bot-logo.png"));
  for (const p of paths) assert.ok(existsSync(`public${p}`), `missing public${p}`);
});

test("no app/favicon.ico shadows the mascot icon", () => {
  assert.equal(existsSync("src/app/favicon.ico"), false);
});
