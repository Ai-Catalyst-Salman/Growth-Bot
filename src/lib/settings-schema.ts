import { z } from "zod";

/**
 * Shared (client + server) schemas for runtime settings and integration
 * definitions. Contains NO secrets — safe to import in client components.
 */

// ---------------------------------------------------------------------------
// System settings groups (rows in public.system_settings keyed by group name)
// ---------------------------------------------------------------------------

const modelName = z
  .string()
  .trim()
  .min(1, "Model is required")
  .max(120)
  .regex(/^[A-Za-z0-9._:/-]+$/, "Only letters, numbers and . _ : / - allowed");

export const llmSettingsSchema = z.object({
  provider: z.enum(["gemini", "groq"]).default("gemini"),
  model: modelName.default("gemini-3.5-flash-lite"),
  fallback_provider: z.enum(["none", "gemini", "groq"]).default("groq"),
  fallback_model: z.string().trim().max(120).default("openai/gpt-oss-120b"),
  temperature: z.coerce.number().min(0).max(2).default(0.4),
  max_output_tokens: z.coerce.number().int().min(64).max(32768).default(1024),
});

export const EMBEDDING_DIMENSIONS = 768 as const;

export const embeddingSettingsSchema = z.object({
  provider: z.literal("gemini").default("gemini"),
  model: modelName.default("gemini-embedding-001"),
  dimensions: z.literal(EMBEDDING_DIMENSIONS).default(EMBEDDING_DIMENSIONS),
});

const slackChannelId = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[CGD][A-Z0-9]{6,}$/, "Slack channel IDs look like C0123ABCD");

export const slackSettingsSchema = z.object({
  allowed_channel_ids: z.array(slackChannelId).max(200).default([]),
  dm_enabled: z.boolean().default(true),
  mention_enabled: z.boolean().default(true),
  grace_window_channel_minutes: z.coerce.number().int().min(0).max(240).default(3),
  grace_window_dm_minutes: z.coerce.number().int().min(0).max(240).default(1),
  log_channel_id: z.union([z.literal(""), slackChannelId]).default(""),
  growth_head_user_id: z
    .union([z.literal(""), z.string().trim().toUpperCase().regex(/^[UW][A-Z0-9]{6,}$/, "Slack user IDs look like U0123ABCD")])
    .default(""),
});

export const settingsSchemas = {
  llm: llmSettingsSchema,
  embedding: embeddingSettingsSchema,
  slack: slackSettingsSchema,
} as const;

export type SettingsGroup = keyof typeof settingsSchemas;
export type LlmSettings = z.infer<typeof llmSettingsSchema>;
export type EmbeddingSettings = z.infer<typeof embeddingSettingsSchema>;
export type SlackSettings = z.infer<typeof slackSettingsSchema>;

export type RuntimeSettings = {
  llm: LlmSettings;
  embedding: EmbeddingSettings;
  slack: SlackSettings;
};

// ---------------------------------------------------------------------------
// Integration providers
// ---------------------------------------------------------------------------

export const PROVIDER_TYPES = ["gemini", "groq", "slack", "postgres", "rest_api", "webhook"] as const;
export type ProviderType = (typeof PROVIDER_TYPES)[number];

export const CUSTOM_PROVIDER_TYPES = ["postgres", "rest_api", "webhook"] as const;
export type CustomProviderType = (typeof CUSTOM_PROVIDER_TYPES)[number];

export type SecretFieldDef = {
  key: string;
  label: string;
  placeholder?: string;
  required: boolean;
  help?: string;
};

export type ConfigFieldDef = {
  key: string;
  label: string;
  type: "text" | "url" | "select";
  options?: readonly string[];
  placeholder?: string;
  required: boolean;
  defaultValue?: string;
  help?: string;
};

export type ProviderDef = {
  label: string;
  description: string;
  secretFields: SecretFieldDef[];
  configFields: ConfigFieldDef[];
};

export const PROVIDERS: Record<ProviderType, ProviderDef> = {
  gemini: {
    label: "Google Gemini",
    description: "Chat + embeddings. Test lists the models your key can use.",
    secretFields: [{ key: "api_key", label: "API key", placeholder: "AIza…", required: true }],
    configFields: [],
  },
  groq: {
    label: "Groq",
    description: "Fast chat completions (OpenAI-compatible API).",
    secretFields: [{ key: "api_key", label: "API key", placeholder: "gsk_…", required: true }],
    configFields: [],
  },
  slack: {
    label: "Slack Bot",
    description: "Bot token is verified live with auth.test.",
    secretFields: [
      { key: "bot_token", label: "Bot token", placeholder: "xoxb-…", required: true },
      {
        key: "signing_secret",
        label: "Signing secret",
        placeholder: "32-char hex",
        required: true,
        help: "Used to verify incoming Slack requests. Format is checked; Slack has no API to verify it remotely.",
      },
    ],
    configFields: [],
  },
  postgres: {
    label: "PostgreSQL database",
    description: "External Postgres (Supabase, Neon, RDS…). Test runs SELECT version().",
    secretFields: [
      {
        key: "connection_string",
        label: "Connection string",
        placeholder: "postgresql://user:password@host:5432/dbname",
        required: true,
      },
    ],
    configFields: [
      {
        key: "ssl_mode",
        label: "SSL",
        type: "select",
        options: ["require", "no-verify", "disable"],
        defaultValue: "require",
        required: true,
        help: "no-verify = encrypted but accepts self-signed certs.",
      },
    ],
  },
  rest_api: {
    label: "REST API",
    description: "Any HTTP API. Test sends a GET to base URL + health path.",
    secretFields: [{ key: "api_key", label: "API key / token", placeholder: "optional", required: false }],
    configFields: [
      { key: "base_url", label: "Base URL", type: "url", placeholder: "https://api.example.com", required: true },
      { key: "health_path", label: "Health path", type: "text", placeholder: "/health", defaultValue: "/", required: false },
      {
        key: "auth_type",
        label: "Auth",
        type: "select",
        options: ["none", "bearer", "header"],
        defaultValue: "bearer",
        required: true,
      },
      {
        key: "auth_header_name",
        label: "Header name (for 'header' auth)",
        type: "text",
        placeholder: "X-API-Key",
        defaultValue: "X-API-Key",
        required: false,
      },
    ],
  },
  webhook: {
    label: "Webhook",
    description: "Outgoing webhook. Test POSTs a small JSON ping.",
    secretFields: [
      {
        key: "signing_secret",
        label: "Signing secret",
        placeholder: "optional",
        required: false,
        help: "If set, requests include X-Signature: sha256=<HMAC of body>.",
      },
    ],
    configFields: [{ key: "url", label: "Webhook URL", type: "url", placeholder: "https://hooks.example.com/…", required: true }],
  },
};

/** Validates the non-secret config object for a provider. */
export function validateProviderConfig(provider: ProviderType, input: Record<string, string>) {
  const def = PROVIDERS[provider];
  const out: Record<string, string> = {};
  const errors: string[] = [];
  for (const f of def.configFields) {
    const raw = (input[f.key] ?? "").trim() || f.defaultValue || "";
    if (f.required && !raw) {
      errors.push(`${f.label} is required`);
      continue;
    }
    if (raw.length > 500) {
      errors.push(`${f.label} is too long`);
      continue;
    }
    if (f.type === "url" && raw) {
      try {
        const u = new URL(raw);
        if (u.protocol !== "https:" && u.protocol !== "http:") throw new Error();
      } catch {
        errors.push(`${f.label} must be a valid http(s) URL`);
        continue;
      }
    }
    if (f.type === "select" && raw && !f.options?.includes(raw)) {
      errors.push(`${f.label} has an invalid value`);
      continue;
    }
    if (raw) out[f.key] = raw;
  }
  return { config: out, errors };
}

/** What the browser is allowed to see about an integration. */
export type PublicIntegration = {
  id: string;
  slug: string | null;
  name: string;
  provider: ProviderType;
  is_builtin: boolean;
  enabled: boolean;
  config: Record<string, string>;
  secret_preview: Record<string, string>;
  last_test_status: "untested" | "ok" | "error";
  last_test_message: string | null;
  last_test_details: { models?: string[]; embedding_models?: string[] } & Record<string, unknown>;
  last_tested_at: string | null;
  updated_at: string;
};

export type ActionResult<T = undefined> =
  | { ok: true; message?: string; data?: T }
  | { ok: false; error: string };
