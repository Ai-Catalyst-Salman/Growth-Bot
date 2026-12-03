import { z } from "zod";
import { adminRoute, json } from "@/lib/api";
import { UserError } from "@/lib/knowledge/pipeline";
import { reviewSchema } from "@/lib/rules/schema";
import { deleteRule, reviewRule } from "@/lib/rules/deps";

function ruleId(id: string | undefined): string {
  const parsed = z.uuid().safeParse(id);
  if (!parsed.success) throw new UserError("Invalid rule id");
  return parsed.data;
}

/** PATCH { action: "approve" | "reject" } or { action: "edit_approve", title, rule_text, category, priority } */
export const PATCH = adminRoute(async (req, { admin, params }) => {
  const id = ruleId(params.id);
  const raw = await req.json().catch(() => {
    throw new UserError("Invalid JSON body");
  });
  const input = reviewSchema.parse(raw);
  await reviewRule(id, input, admin.id);
  return json({ ok: true, message: input.action === "reject" ? "Rule rejected" : "Rule approved" });
});

export const DELETE = adminRoute(async (_req, { params }) => {
  await deleteRule(ruleId(params.id));
  return json({ ok: true, message: "Rule deleted" });
});
