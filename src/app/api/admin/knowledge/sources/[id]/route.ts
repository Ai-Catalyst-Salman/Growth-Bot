import { z } from "zod";
import { adminRoute, json } from "@/lib/api";
import { createKnowledgeDeps } from "@/lib/knowledge/deps";
import { UserError, deleteSource, getSourcePreview } from "@/lib/knowledge/pipeline";

function sourceId(params: Record<string, string>): string {
  const parsed = z.uuid().safeParse(params.id);
  if (!parsed.success) throw new UserError("Invalid source id");
  return parsed.data;
}

/** GET → first 400 chars of the text / transcript. */
export const GET = adminRoute(async (_req, { params }) => {
  const preview = await getSourcePreview(createKnowledgeDeps(), sourceId(params));
  return json({ ok: true, data: { preview } });
});

/** DELETE → removes the source, its chunks (cascade) and its stored file. */
export const DELETE = adminRoute(async (_req, { params }) => {
  const { storageWarning } = await deleteSource(createKnowledgeDeps(), sourceId(params));
  return json({
    ok: true,
    message: storageWarning ? "Deleted (stored file could not be removed — it's private and harmless)" : "Deleted",
  });
});
