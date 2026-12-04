import { after } from "next/server";
import { getSecret, getSettings } from "@/lib/config";
import { handleHumanReply, handleQuestion, MAX_BODY_BYTES, routeEvent, verifySlackSignature } from "@/lib/slack/core";
import { createSlackDeps } from "@/lib/slack/deps";

// Grace window (≤ 4 min) + answer deadline run in after(); needs Vercel Pro/Fluid or Node.
export const maxDuration = 300;

const plain = (status: number, body = "") => new Response(body, { status, headers: { "Content-Type": "text/plain" } });

/** Slack Events API. Unauthenticated by session — every request must carry a valid Slack signature. */
export async function POST(req: Request): Promise<Response> {
  if (Number(req.headers.get("content-length") ?? 0) > MAX_BODY_BYTES) return plain(413);
  const body = await req.text();
  if (body.length > MAX_BODY_BYTES) return plain(413);

  let secret: string;
  try {
    secret = await getSecret("slack", "signing_secret");
  } catch {
    return plain(503); // Slack integration not enabled/configured
  }
  const ok = verifySlackSignature({
    secret,
    timestamp: req.headers.get("x-slack-request-timestamp"),
    signature: req.headers.get("x-slack-signature"),
    body,
    nowS: Math.floor(Date.now() / 1000),
  });
  if (!ok) return plain(401);

  let payload: unknown;
  try {
    payload = JSON.parse(body);
  } catch {
    return plain(400);
  }

  const action = routeEvent(payload, await getSettings("slack"));
  if (action.kind === "challenge") return plain(200, action.challenge);
  if (action.kind === "question") after(() => handleQuestion(createSlackDeps(), action.q));
  if (action.kind === "human_reply") after(() => handleHumanReply(createSlackDeps(), action));
  return plain(200); // ack within Slack's 3 s, work continues in after()
}
