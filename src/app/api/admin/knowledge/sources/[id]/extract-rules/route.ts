import { after } from "next/server";
import { z } from "zod";
import { adminRoute, json } from "@/lib/api";
import { UserError } from "@/lib/knowledge/pipeline";
import { extractRules, startExtraction } from "@/lib/rules/core";
import { createRuleDeps } from "@/lib/rules/deps";

export const maxDuration = 300;

/** POST → extracts pending rules from an indexed source in the background (202). */
export const POST = adminRoute(async (_req, { params }) => {
  const parsed = z.uuid().safeParse(params.id);
  if (!parsed.success) throw new UserError("Invalid source id");
  const id = parsed.data;
  const deps = createRuleDeps();
  await startExtraction(deps, id);
  after(() => extractRules(deps, id));
  return json({ ok: true, data: { id }, message: "Finding rules in the background" }, 202);
});
