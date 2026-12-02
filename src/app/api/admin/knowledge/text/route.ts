import { after } from "next/server";
import { adminRoute, json } from "@/lib/api";
import { createKnowledgeDeps } from "@/lib/knowledge/deps";
import { UserError, createSource, processSource } from "@/lib/knowledge/pipeline";
import { pasteSchema } from "@/lib/knowledge/schema";

export const maxDuration = 300;

/** POST { title, source_tag, text } → 202 { id } ; indexing continues in the background. */
export const POST = adminRoute(async (req, { admin }) => {
  const raw = await req.json().catch(() => {
    throw new UserError("Invalid JSON body");
  });
  const input = pasteSchema.parse(raw);
  const deps = createKnowledgeDeps();
  const { id, reused } = await createSource(deps, { kind: "manual", title: input.title, sourceTag: input.source_tag, text: input.text }, admin.id);
  after(() => processSource(deps, id));
  return json({ ok: true, data: { id }, message: reused ? "Retrying the earlier failed copy" : "Queued — indexing in the background" }, 202);
});
