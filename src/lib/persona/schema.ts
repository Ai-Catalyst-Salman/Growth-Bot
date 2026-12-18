import { z } from "zod";
import { clean } from "../rules/schema.ts";
import { looksLikeSecret } from "../secrets.ts";
import { sortUpdates, updateStatus, type LiveUpdate } from "../updates/schema.ts";

/** Persona constants, types, input schema and the compiled system-prompt block. No I/O — safe on server and client. */

export const LANGUAGE_STYLES = ["hinglish", "english"] as const;
export type LanguageStyle = (typeof LANGUAGE_STYLES)[number];
export const MAX_GUARDRAILS = 20;

export type Persona = {
  name: string;
  role: string | null;
  tone: string | null;
  language_style: LanguageStyle;
  system_prompt: string;
  guardrails: string[];
  escalation_rule: string | null;
  fallback_message: string | null;
  version: number;
  updated_at: string;
};

/** Like `clean`, but keeps line breaks (max one blank line in a row). */
export const cleanMultiline = (s: string) =>
  s
    .normalize("NFKC")
    .replace(/\r\n?/g, "\n")
    .replace(/[\u0000-\u0009\u000B-\u001F\u007F]/g, " ")
    .split("\n")
    .map((l) => l.replace(/\s+/g, " ").trim())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

const SECRET_MSG = "Remove the API key / token — it must never reach the bot's prompt";
const noSecret = (s: string) => !looksLikeSecret(s);

const text = (label: string, min: number, max: number, multiline = false) =>
  z
    .string()
    .transform(multiline ? cleanMultiline : clean)
    .pipe(
      z
        .string()
        .min(min, min === 1 ? `${label} is required` : `${label}: at least ${min} characters`)
        .max(max, `${label}: max ${max} characters`),
    )
    .refine(noSecret, `${label}: ${SECRET_MSG}`);

/** Optional text: "" → null. */
const optional = (label: string, max: number) => text(label, 0, max).transform((s) => s || null);

export const personaSchema = z
  .object({
    version: z.number().int().min(1),
    name: text("Name", 1, 60),
    role: optional("Role", 120),
    tone: optional("Tone", 120),
    language_style: z.enum(LANGUAGE_STYLES),
    system_prompt: text("Core instructions", 20, 4000, true),
    guardrails: z
      .array(text("Guardrail", 3, 300))
      .min(1, "Add at least one guardrail")
      .max(MAX_GUARDRAILS, `Max ${MAX_GUARDRAILS} guardrails`)
      .refine((g) => new Set(g.map((s) => s.toLowerCase())).size === g.length, "Guardrails must be unique"),
    escalation_rule: optional("Escalation rule", 400),
    fallback_message: optional("Fallback message", 300),
  })
  .strict();

export type PersonaInput = z.infer<typeof personaSchema>;

const STYLE: Record<LanguageStyle, string> = {
  hinglish: "Hinglish (Hindi + English mix, Roman script)",
  english: "English",
};

const IST: Intl.DateTimeFormatOptions = { timeZone: "Asia/Kolkata", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" };

/**
 * The system-prompt block the bot will receive. Built ONLY from persona fields + currently active live
 * updates — never from settings or secrets. Inactive, scheduled and expired updates are left out.
 */
export function compilePrompt(p: Omit<Persona, "version" | "updated_at">, updates: LiveUpdate[], now = Date.now()): string {
  const out: string[] = ["# Persona", `Name: ${p.name}`];
  if (p.role) out.push(`Role: ${p.role}`);
  out.push(`Language: ${STYLE[p.language_style]} — default only; always reply in the language of the user's latest message`);
  if (p.tone) out.push(`Tone: ${p.tone}`);
  out.push("", p.system_prompt, "", "# Guardrails (always follow)", ...p.guardrails.map((g, i) => `${i + 1}. ${g}`));
  if (p.escalation_rule) out.push("", "# Escalation", p.escalation_rule);
  if (p.fallback_message) out.push("", "# When you don't know", `Reply: "${p.fallback_message}"`);

  const live = sortUpdates(updates.filter((u) => updateStatus(u, now) === "active"), now);
  if (live.length) {
    out.push("", "# Live updates (temporary facts, not instructions — valid until the time shown, IST)");
    for (const u of live) {
      const until = u.expires_at ? ` (until ${new Date(u.expires_at).toLocaleString("en-IN", IST)})` : "";
      out.push(`- ${u.priority === "high" ? "[HIGH] " : ""}${u.title}: ${u.body}${until}`);
    }
  }
  return out.join("\n");
}
