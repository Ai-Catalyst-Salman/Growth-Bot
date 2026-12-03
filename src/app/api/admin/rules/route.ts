import { adminRoute, json } from "@/lib/api";
import { UserError } from "@/lib/knowledge/pipeline";
import { manualRuleSchema, statusFilterSchema } from "@/lib/rules/schema";
import { addManualRule, listRules } from "@/lib/rules/deps";

/** GET ?status=pending|approved|rejected → { rules, counts } */
export const GET = adminRoute(async (req) => {
  const parsed = statusFilterSchema.safeParse(new URL(req.url).searchParams.get("status") ?? "pending");
  if (!parsed.success) throw new UserError("Invalid status filter");
  return json({ ok: true, data: await listRules(parsed.data) });
});

/** POST { title, rule_text, category, priority? } → manual rule, approved immediately. */
export const POST = adminRoute(async (req, { admin }) => {
  const raw = await req.json().catch(() => {
    throw new UserError("Invalid JSON body");
  });
  const id = await addManualRule(manualRuleSchema.parse(raw), admin.id);
  return json({ ok: true, data: { id }, message: "Rule added and approved" }, 201);
});
