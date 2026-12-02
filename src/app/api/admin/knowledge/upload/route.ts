import { after } from "next/server";
import { adminRoute, json } from "@/lib/api";
import { createKnowledgeDeps } from "@/lib/knowledge/deps";
import { validateAudioFile, validateTextFile } from "@/lib/knowledge/files";
import { UserError, createSource, processSource } from "@/lib/knowledge/pipeline";
import { LIMITS, uploadMetaSchema } from "@/lib/knowledge/schema";

export const maxDuration = 300;

/** Multipart overhead allowance on top of the largest file we accept. */
const MAX_BODY_BYTES = LIMITS.audioBytes + 1024 * 1024;

/** POST multipart { kind: text_file|voice_note, source_tag, title?, file } → 202 { id }. */
export const POST = adminRoute(async (req, { admin }) => {
  const length = Number(req.headers.get("content-length") ?? 0);
  if (length > MAX_BODY_BYTES) return json({ ok: false, error: "File is too large (max 25 MB)" }, 413);

  const form = await req.formData().catch(() => {
    throw new UserError("Invalid upload — send multipart/form-data");
  });
  const str = (k: string) => {
    const v = form.get(k);
    return typeof v === "string" && v.trim() ? v : undefined;
  };
  const meta = uploadMetaSchema.parse({ kind: str("kind"), title: str("title"), source_tag: str("source_tag") });
  const file = form.get("file");
  if (!(file instanceof File)) throw new UserError("Choose a file to upload");

  const cap = meta.kind === "text_file" ? LIMITS.textFileBytes : LIMITS.audioBytes;
  if (file.size > cap) throw new UserError(meta.kind === "text_file" ? "Text files must be 2 MB or smaller" : "Voice notes must be 25 MB or smaller");
  const bytes = new Uint8Array(await file.arrayBuffer());

  const deps = createKnowledgeDeps();
  let created: { id: string; reused: boolean };
  if (meta.kind === "text_file") {
    const v = validateTextFile(file.name, bytes);
    if (!v.ok) throw new UserError(v.error);
    created = await createSource(
      deps,
      { kind: "text_file", title: meta.title, sourceTag: meta.source_tag, filename: file.name, text: v.text, bytes },
      admin.id,
    );
  } else {
    const v = validateAudioFile(file.name, bytes);
    if (!v.ok) throw new UserError(v.error);
    created = await createSource(
      deps,
      { kind: "voice_note", title: meta.title, sourceTag: meta.source_tag, filename: file.name, ext: v.ext, mime: v.mime, bytes },
      admin.id,
    );
  }

  after(() => processSource(deps, created.id));
  return json(
    {
      ok: true,
      data: { id: created.id },
      message: created.reused
        ? "Retrying the earlier failed copy"
        : meta.kind === "voice_note"
          ? "Uploaded — transcribing and indexing in the background"
          : "Uploaded — indexing in the background",
    },
    202,
  );
});
