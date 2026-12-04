import "server-only";
import { createAdminClient } from "@/lib/supabase/admin";
import { UserError } from "../knowledge/pipeline.ts";
import { listActiveUpdates } from "../updates/deps.ts";
import { compilePrompt, LANGUAGE_STYLES, type LanguageStyle, type Persona, type PersonaInput } from "./schema.ts";

/** Real wiring (service role — callers must have checked admin first). */

const COLS = "name, role, tone, language_style, system_prompt, guardrails, escalation_rule, fallback_message, version, updated_at";

function toPersona(r: Record<string, unknown>): Persona {
  return {
    ...(r as Omit<Persona, "guardrails" | "language_style">),
    language_style: LANGUAGE_STYLES.includes(r.language_style as LanguageStyle) ? (r.language_style as LanguageStyle) : "hinglish",
    guardrails: Array.isArray(r.guardrails) ? r.guardrails.filter((g): g is string => typeof g === "string") : [],
  };
}

export async function getActivePersona(): Promise<Persona | null> {
  const { data, error } = await createAdminClient().from("persona_config").select(COLS).eq("is_active", true).maybeSingle();
  if (error) throw new Error(`Database read failed: ${error.message}`);
  return data ? toPersona(data) : null;
}

export async function getPersonaWithPreview(): Promise<{ persona: Persona | null; preview: string | null }> {
  const [persona, updates] = await Promise.all([getActivePersona(), listActiveUpdates()]);
  return { persona, preview: persona ? compilePrompt(persona, updates) : null };
}

/**
 * Saves over the active row only if it is still at `input.version` (optimistic concurrency).
 * Returns the new version, or "stale" when someone else saved first.
 */
export async function savePersona(input: PersonaInput, adminId: string): Promise<number | "stale"> {
  const { version, ...fields } = input;
  const db = createAdminClient();
  const { data, error } = await db
    .from("persona_config")
    .update({ ...fields, updated_by: adminId })
    .eq("is_active", true)
    .eq("version", version)
    .select("version");
  if (error) throw new Error(`Database update failed: ${error.message}`);
  if (data?.length) return data[0].version as number;
  if (!(await getActivePersona())) throw new UserError("No active persona found — re-run supabase/schema.sql to seed one");
  return "stale";
}
