import { adminRoute, json } from "@/lib/api";
import { UserError } from "@/lib/knowledge/pipeline";
import { answerQuestion, createLimiter } from "@/lib/rag/core";
import { createRagDeps } from "@/lib/rag/deps";
import { ragQuestionSchema } from "@/lib/rag/schema";

export const maxDuration = 60;

const MAX_BODY_BYTES = 8_192;
const limiter = createLimiter(10, 60_000);

/** POST { question, topK?, minSimilarity? } → dry-run RAG answer (nothing is logged or sent to Slack). */
export const POST = adminRoute(async (req, { admin }) => {
  if (Number(req.headers.get("content-length") ?? 0) > MAX_BODY_BYTES) throw new UserError("Request too large");
  const text = await req.text();
  if (text.length > MAX_BODY_BYTES) throw new UserError("Request too large");
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new UserError("Invalid JSON body");
  }
  const input = ragQuestionSchema.parse(raw);

  const release = limiter.acquire(admin.id);
  if (typeof release === "string") return json({ ok: false, error: release }, 429);
  try {
    return json({ ok: true, data: await answerQuestion(createRagDeps(), input) });
  } finally {
    release();
  }
});
