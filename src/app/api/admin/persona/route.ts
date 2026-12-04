import { adminRoute, json } from "@/lib/api";
import { UserError } from "@/lib/knowledge/pipeline";
import { personaSchema } from "@/lib/persona/schema";
import { getPersonaWithPreview, savePersona } from "@/lib/persona/deps";

/** GET → { persona, preview } (preview = compiled system-prompt block; contains no secrets). */
export const GET = adminRoute(async () => json({ ok: true, data: await getPersonaWithPreview() }));

/** PUT { version, name, role, tone, language_style, system_prompt, guardrails[], escalation_rule, fallback_message } */
export const PUT = adminRoute(async (req, { admin }) => {
  const raw = await req.json().catch(() => {
    throw new UserError("Invalid JSON body");
  });
  const version = await savePersona(personaSchema.parse(raw), admin.id);
  if (version === "stale") return json({ ok: false, error: "Someone saved the persona after you opened it — reload to get the latest version" }, 409);
  return json({ ok: true, data: { version }, message: `Persona saved — version ${version}` });
});
