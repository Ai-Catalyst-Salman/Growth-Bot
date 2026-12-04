import { z } from "zod";
import { adminRoute, json } from "@/lib/api";
import { UserError } from "@/lib/knowledge/pipeline";
import { learnFromLog } from "@/lib/logs/core";
import { createLearnDeps } from "@/lib/logs/deps";
import { createLimiter } from "@/lib/rag/core";

export const maxDuration = 60;

const limiter = createLimiter(10, 60_000);

/** POST → extracts PENDING rule candidates from one Slack conversation (never auto-approved). */
export const POST = adminRoute(async (_req, { admin, params }) => {
  const id = z.uuid().safeParse(params.id);
  if (!id.success) throw new UserError("Invalid log id");
  const release = limiter.acquire(admin.id);
  if (typeof release === "string") return json({ ok: false, error: "Too many requests — wait a minute and try again" }, 429);
  try {
    const n = await learnFromLog(createLearnDeps(), id.data, admin.id);
    return json({ ok: true, data: { count: n }, message: `${n} rule${n === 1 ? "" : "s"} sent to review (Knowledge base → Rules → Pending)` });
  } finally {
    release();
  }
});
