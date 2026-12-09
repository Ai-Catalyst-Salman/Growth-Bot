import { adminRoute, json } from "@/lib/api";
import { UserError } from "@/lib/knowledge/pipeline";
import { platformLogQuerySchema } from "@/lib/platform-logs/core";
import { listPlatformEvents } from "@/lib/platform-logs/deps";

/** GET ?source=…&status=…&q=… → newest platform events (redacted), plus sources that failed to load. */
export const GET = adminRoute(async (req) => {
  const sp = new URL(req.url).searchParams;
  const parsed = platformLogQuerySchema.safeParse({
    source: sp.get("source") || undefined,
    status: sp.get("status") || undefined,
    q: sp.get("q") || undefined,
  });
  if (!parsed.success) throw new UserError("Invalid log filter");
  return json({ ok: true, data: await listPlatformEvents(parsed.data) });
});
