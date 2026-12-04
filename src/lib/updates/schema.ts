import { z } from "zod";
import { clean } from "../rules/schema.ts";
import { looksLikeSecret } from "../secrets.ts";

/** Live-update constants, types, input schemas and status logic. No I/O — safe on server and client. */

export const HOUR_MS = 3_600_000;
export const MIN_EXPIRY_MS = HOUR_MS;
export const MAX_EXPIRY_MS = 30 * 24 * HOUR_MS;

export type UpdatePriority = "normal" | "high";
export type UpdateStatus = "active" | "scheduled" | "expired" | "off";

export type LiveUpdate = {
  id: string;
  title: string;
  body: string;
  priority: UpdatePriority;
  is_active: boolean;
  starts_at: string;
  expires_at: string | null; // null only on legacy rows (pre-2C)
  created_at: string;
  updated_at: string;
};

/** Returns an error message, or null when `iso` is 1 hour – 30 days from `now`. */
export function expiryError(iso: string, now = Date.now()): string | null {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return "Expiry must be a valid date";
  if (t < now + MIN_EXPIRY_MS) return "Expiry must be at least 1 hour from now";
  if (t > now + MAX_EXPIRY_MS) return "Expiry can be at most 30 days away — use a knowledge rule for permanent info";
  return null;
}

export function updateStatus(u: Pick<LiveUpdate, "is_active" | "starts_at" | "expires_at">, now = Date.now()): UpdateStatus {
  if (u.expires_at && Date.parse(u.expires_at) <= now) return "expired";
  if (!u.is_active) return "off";
  if (Date.parse(u.starts_at) > now) return "scheduled";
  return "active";
}

const RANK: Record<UpdateStatus, number> = { active: 0, scheduled: 1, off: 2, expired: 3 };

/** Active first, then high priority, then soonest expiry. */
export function sortUpdates(list: LiveUpdate[], now = Date.now()): LiveUpdate[] {
  const exp = (u: LiveUpdate) => (u.expires_at ? Date.parse(u.expires_at) : Infinity);
  return [...list].sort(
    (a, b) =>
      RANK[updateStatus(a, now)] - RANK[updateStatus(b, now)] ||
      Number(b.priority === "high") - Number(a.priority === "high") ||
      exp(a) - exp(b),
  );
}

const noSecret = (s: string) => !looksLikeSecret(s);
const SECRET_MSG = "Remove the API key / token — it must never reach the bot's prompt";

const fields = {
  title: z.string().transform(clean).pipe(z.string().min(1, "Title is required").max(120, "Title: max 120 characters")).refine(noSecret, SECRET_MSG),
  body: z.string().transform(clean).pipe(z.string().min(3, "Details are required").max(1000, "Details: max 1000 characters")).refine(noSecret, SECRET_MSG),
  priority: z.enum(["normal", "high"]),
  expires_at: z.iso.datetime({ offset: true, error: "Expiry must be a valid date" }).superRefine((v, ctx) => {
    const e = expiryError(v);
    if (e) ctx.addIssue({ code: "custom", message: e });
  }),
};

export const createUpdateSchema = z.object(fields).strict();

export const patchUpdateSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("toggle"), is_active: z.boolean() }).strict(),
  z.object({ action: z.literal("edit"), ...fields }).strict(),
]);

export type CreateUpdateInput = z.infer<typeof createUpdateSchema>;
