import { z } from "zod";

/**
 * Shared (client + server) knowledge-base constants, input schemas and the
 * public source shape. Contains no secrets — safe in client components.
 */

export const SOURCE_TAGS = ["whatsapp", "slack", "granola", "sop", "email", "meeting", "other"] as const;
export type SourceTag = (typeof SOURCE_TAGS)[number];

export const SOURCE_TAG_LABELS: Record<SourceTag, string> = {
  whatsapp: "WhatsApp",
  slack: "Slack",
  granola: "Granola",
  sop: "SOP",
  email: "Email",
  meeting: "Meeting",
  other: "Other",
};

export const LIMITS = {
  textChars: 200_000,
  textFileBytes: 2_097_152, // 2 MB
  audioBytes: 26_214_400, // 25 MB — bucket limit + Groq free-tier cap
  title: 160,
} as const;

export const AUDIO_EXTS = ["mp3", "wav", "m4a", "webm", "ogg"] as const;
export type AudioExt = (typeof AUDIO_EXTS)[number];

/** A source stuck in "processing" longer than this can be retried. */
export const STALE_PROCESSING_MS = 10 * 60 * 1000;

export const pasteSchema = z.object({
  title: z.string().trim().min(1, "Title is required").max(LIMITS.title),
  source_tag: z.enum(SOURCE_TAGS),
  text: z.string().min(1, "Text is required").max(LIMITS.textChars, "Text is longer than 200,000 characters"),
});

export const uploadMetaSchema = z.object({
  kind: z.enum(["text_file"]), // voice notes: /transcribe → reviewed transcript saved as text_file
  title: z.string().trim().max(LIMITS.title).optional(),
  source_tag: z.enum(SOURCE_TAGS),
});

export type SourceType = "manual" | "text_file" | "voice_note";
export type KnowledgeStatus = "pending" | "processing" | "indexed" | "failed";

/** What the browser is allowed to see about a knowledge source. */
export type KnowledgeSource = {
  id: string;
  source_type: SourceType;
  source_tag: SourceTag;
  title: string;
  status: KnowledgeStatus;
  error: string | null;
  chunk_count: number;
  size_bytes: number | null;
  mime_type: string | null;
  /** First 400 chars of the text / transcript. */
  preview: string | null;
  metadata: { duration_s?: number; language?: string; original_filename?: string };
  created_at: string;
  updated_at: string;
  processing_started_at: string | null;
  indexed_at: string | null;
  rules_status: "idle" | "extracting" | "done" | "failed";
  rules_error: string | null;
  rules_started_at: string | null;
  rules_extracted_at: string | null;
};
