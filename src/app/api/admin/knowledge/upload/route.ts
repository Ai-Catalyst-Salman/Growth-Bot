import { after } from "next/server";
import { adminRoute, json } from "@/lib/api";
import { createKnowledgeDeps } from "@/lib/knowledge/deps";
import { validateTextFile } from "@/lib/knowledge/files";
import { UserError, createSource, processSource } from "@/lib/knowledge/pipeline";
import { LIMITS, uploadMetaSchema } from "@/lib/knowledge/schema";

export const maxDuration = 300;

/** Multipart overhead allowance on top of the largest file we accept. */
const MAX_BODY_BYTES = LIMITS.textFileBytes + 1024 * 1024;

/**
 * POST multipart { kind: text_file, source_tag, title?, file } → 202 { id }.
 * Raw audio is never stored: voice notes go through /transcribe, and the
 * reviewed transcript comes back here as a .txt file.
 */
export const POST = adminRoute(async (req, { admin }) => {
  const length = Number(req.headers.get("content-length") ?? 0);
  if (length > MAX_BODY_BYTES) return json({ ok: false, error: "Text files must be 2 MB or smaller" }, 413);

  const form = await req.formData().catch(() => {
    throw new UserError("Invalid upload — send multipart/form-data");
  });
  const str = (k: string) => {
    const v = form.get(k);
    return typeof v === "string" && v.trim() ? v : undefined;
  };
  if (str("kind") === "voice_note") throw new UserError("Audio files aren't stored — transcribe the voice note, review it, then save the text");
  const meta = uploadMetaSchema.parse({ kind: str("kind"), title: str("title"), source_tag: str("source_tag") });
  const file = form.get("file");
  if (!(file instanceof File)) throw new UserError("Choose a file to upload");
  if (file.size > LIMITS.textFileBytes) throw new UserError("Text files must be 2 MB or smaller");
  const bytes = new Uint8Array(await file.arrayBuffer());

  const v = validateTextFile(file.name, bytes);
  if (!v.ok) throw new UserError(v.error);
  const deps = createKnowledgeDeps();
  const created = await createSource(
    deps,
    { kind: "text_file", title: meta.title, sourceTag: meta.source_tag, filename: file.name, text: v.text, bytes },
    admin.id,
  );

  after(() => processSource(deps, created.id));
  return json(
    { ok: true, data: { id: created.id }, message: created.reused ? "Retrying the earlier failed copy" : "Uploaded — indexing in the background" },
    202,
  );
});
