import { z } from "zod";

/** Rule constants, types and input schemas. No I/O — safe on server and client. */

export const RULE_CATEGORIES = ["vendor", "client", "pricing", "operations", "communication", "compliance", "other"] as const;
export type RuleCategory = (typeof RULE_CATEGORIES)[number];
export const RULE_STATUSES = ["pending", "approved", "rejected"] as const;
export type RuleStatus = (typeof RULE_STATUSES)[number];
export const PRIORITY = { normal: 0, high: 1 } as const;
export type Priority = keyof typeof PRIORITY;

export type Rule = {
  id: string;
  title: string;
  rule_text: string;
  category: RuleCategory | null;
  priority: Priority;
  status: RuleStatus;
  evidence: string | null;
  raw_input_id: string | null;
  source_title: string | null;
  created_at: string;
  reviewed_at: string | null;
};

const CONTROL = /[\u0000-\u001F\u007F]/g;
export const clean = (s: string) => s.normalize("NFKC").replace(CONTROL, " ").replace(/\s+/g, " ").trim();

const field = {
  title: z.string().transform(clean).pipe(z.string().min(1, "Title is required").max(80, "Title: max 80 characters")),
  rule_text: z.string().transform(clean).pipe(z.string().min(3, "Rule text is required").max(400, "Rule: max 400 characters")),
  category: z.enum(RULE_CATEGORIES),
  priority: z.enum(["normal", "high"]),
};

export const manualRuleSchema = z.object({ ...field, priority: field.priority.default("high") }).strict();

export const reviewSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("approve") }).strict(),
  z.object({ action: z.literal("reject") }).strict(),
  z.object({ action: z.literal("edit_approve"), ...field }).strict(),
]);

export const statusFilterSchema = z.enum(RULE_STATUSES);
