import { adminRoute, json } from "@/lib/api";
import { UserError } from "@/lib/knowledge/pipeline";
import { createUpdateSchema } from "@/lib/updates/schema";
import { createUpdate, listUpdates } from "@/lib/updates/deps";

/** GET → LiveUpdate[] (active first; expired ones included so they can be edited or deleted). */
export const GET = adminRoute(async () => json({ ok: true, data: await listUpdates() }));

/** POST { title, body, priority, expires_at } — expiry must be 1 hour – 30 days away. */
export const POST = adminRoute(async (req, { admin }) => {
  const raw = await req.json().catch(() => {
    throw new UserError("Invalid JSON body");
  });
  const id = await createUpdate(createUpdateSchema.parse(raw), admin.id);
  return json({ ok: true, data: { id }, message: "Live update published" }, 201);
});
