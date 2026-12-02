import { after } from "next/server";
import { z } from "zod";
import { adminRoute, json } from "@/lib/api";
import { createKnowledgeDeps } from "@/lib/knowledge/deps";
import { UserError, canReprocess, processSource } from "@/lib/knowledge/pipeline";

export const maxDuration = 300;

/** POST → re-runs a failed (or stuck) source in the background. */
export const POST = adminRoute(async (_req, { params }) => {
  const parsed = z.uuid().safeParse(params.id);
  if (!parsed.success) throw new UserError("Invalid source id");
  const id = parsed.data;

  const deps = createKnowledgeDeps();
  const row = await deps.getSource(id);
  if (!row) throw new UserError("Source not found — it may already be deleted");
  if (!canReprocess(row)) {
    throw new UserError(row.status === "indexed" ? "Already indexed" : "Already processing — give it a few minutes");
  }
  await deps.updateSource(id, { status: "pending", error: null });
  after(() => processSource(deps, id));
  return json({ ok: true, data: { id }, message: "Retrying in the background" }, 202);
});
