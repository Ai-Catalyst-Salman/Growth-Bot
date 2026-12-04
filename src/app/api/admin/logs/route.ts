import { adminRoute, json } from "@/lib/api";
import { UserError } from "@/lib/knowledge/pipeline";
import { logQuerySchema } from "@/lib/logs/schema";
import { listLogs } from "@/lib/logs/deps";

/** GET ?status=…&before=ISO → newest Slack logs (one page). */
export const GET = adminRoute(async (req) => {
  const sp = new URL(req.url).searchParams;
  const parsed = logQuerySchema.safeParse({ status: sp.get("status") || undefined, before: sp.get("before") || undefined });
  if (!parsed.success) throw new UserError("Invalid log filter");
  return json({ ok: true, data: await listLogs(parsed.data) });
});
