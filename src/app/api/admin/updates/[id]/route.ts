import { z } from "zod";
import { adminRoute, json } from "@/lib/api";
import { UserError } from "@/lib/knowledge/pipeline";
import { patchUpdateSchema } from "@/lib/updates/schema";
import { deleteUpdate, editUpdate, setActive } from "@/lib/updates/deps";

function updateId(id: string | undefined): string {
  const parsed = z.uuid().safeParse(id);
  if (!parsed.success) throw new UserError("Invalid update id");
  return parsed.data;
}

/** PATCH { action: "toggle", is_active } or { action: "edit", title, body, priority, expires_at } */
export const PATCH = adminRoute(async (req, { params }) => {
  const id = updateId(params.id);
  const raw = await req.json().catch(() => {
    throw new UserError("Invalid JSON body");
  });
  const input = patchUpdateSchema.parse(raw);
  if (input.action === "toggle") {
    await setActive(id, input.is_active);
    return json({ ok: true, message: input.is_active ? "Update switched on" : "Update switched off" });
  }
  await editUpdate(id, { title: input.title, body: input.body, priority: input.priority, expires_at: input.expires_at });
  return json({ ok: true, message: "Update saved" });
});

export const DELETE = adminRoute(async (_req, { params }) => {
  await deleteUpdate(updateId(params.id));
  return json({ ok: true, message: "Update deleted" });
});
