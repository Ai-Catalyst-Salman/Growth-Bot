import { z } from "zod";
import { clean } from "../rules/schema.ts";

/** RAG constants, request schema and result types. No I/O — safe on server and client. */

export const TOP_K = 6;
export const MAX_TOP_K = 12;
export const MIN_SIMILARITY = 0.5;
export const MAX_RULES = 40;
export const MAX_RULE_CHARS = 8000;
export const MAX_QUESTION = 1000;
export const MAX_ANSWER = 4000;
export const SNIPPET_CHARS = 300;
export const MAX_HISTORY = 6;
export const MAX_HISTORY_TEXT = 500;

export const ragQuestionSchema = z
  .object({
    question: z
      .string()
      .transform(clean)
      .pipe(z.string().min(3, "Question: at least 3 characters").max(MAX_QUESTION, `Question: max ${MAX_QUESTION} characters`)),
    topK: z.number().int().min(1).max(MAX_TOP_K).optional(),
    minSimilarity: z.number().min(0.3).max(0.9).optional(),
    /** Earlier messages in the same thread, oldest first (untrusted). */
    history: z
      .array(
        z
          .object({
            role: z.enum(["user", "assistant"]),
            text: z.string().transform(clean).pipe(z.string().min(1).max(MAX_HISTORY_TEXT)),
          })
          .strict(),
      )
      .max(MAX_HISTORY)
      .optional(),
  })
  .strict();

export type RagQuestion = z.infer<typeof ragQuestionSchema>;
export type HistoryTurn = NonNullable<RagQuestion["history"]>[number];

export type Chunk = { id: string; raw_input_id: string; content: string; similarity: number; source_title: string | null };
export type ContextRule = { id: string; title: string; rule_text: string; priority: number };

export type Citation = { ref: string; sourceTitle: string | null; rawInputId: string; similarity: number; snippet: string };

/** Why the guardrails stepped in (recorded in logs/traces). */
export type RagGuard = {
  injection: "question" | "retrieved" | null;
  /** The model answered without citing any rule or excerpt → replaced by the fallback. */
  ungrounded: boolean;
  /** Rule/excerpt refs whose text looked like an injection attempt. */
  flaggedRefs: string[];
};

export const NO_GUARD: RagGuard = { injection: null, ungrounded: false, flaggedRefs: [] };

export type RagResult = {
  answer: string;
  guard: RagGuard;
  citations: Citation[];
  matchedRulesCount: number;
  usedFallback: boolean;
  modelUsed: string | null; // null = no model call (nothing relevant found)
  escalated: boolean;
  latencyMs: number;
  debug: { rules: { id: string; title: string; priority: "high" | "normal" }[]; chunks: Citation[] };
};
