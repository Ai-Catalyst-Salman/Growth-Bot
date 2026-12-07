import "server-only";
import { createAdminClient } from "@/lib/supabase/admin";
import { decryptJson } from "@/lib/crypto";
import { assertPublicUrl } from "@/lib/integrations/net-guard";
import type { LlmTarget } from "@/lib/llm/core";
import {
  customLlmId,
  normalizeLlmBaseUrl,
  settingsSchemas,
  type PublicIntegration,
  type ProviderType,
  type RuntimeSettings,
  type SettingsGroup,
} from "@/lib/settings-schema";

/**
 * Dynamic runtime config loader.
 *
 * Reads system_settings + external_integrations from Supabase with the
 * service-role key and keeps a short-lived in-memory snapshot:
 *   - Saves made through the Admin UI call invalidateConfigCache(), so the
 *     current server instance sees the change on the very next request.
 *   - Other instances (serverless) poll the tiny config_version row at most
 *     every VERSION_CHECK_MS and reload when it changed (DB triggers bump it).
 *   - MAX_AGE_MS is a hard upper bound in case version checks keep failing.
 *
 * Decrypted secrets never leave the server: use getIntegrationSecrets() only
 * in server code that calls the external service.
 */

const VERSION_CHECK_MS = 2_000;
const MAX_AGE_MS = 60_000;

type IntegrationRow = PublicIntegration & { secret_ciphertext: string | null };

type Snapshot = {
  version: number;
  loadedAt: number;
  checkedAt: number;
  settings: Record<string, unknown>;
  integrations: IntegrationRow[];
};

let snapshot: Snapshot | null = null;
let inflight: Promise<Snapshot> | null = null;

export function invalidateConfigCache() {
  snapshot = null;
}

export function integrationAad(id: string) {
  return `integration:${id}`;
}

async function fetchVersion(): Promise<number> {
  const { data, error } = await createAdminClient()
    .from("config_version")
    .select("version")
    .eq("id", 1)
    .single();
  if (error) {
    if (error.code === "42501") {
      throw new Error(
        "Database permission denied for the server key. Run the 'grant ... to service_role' block from supabase/schema.sql in the Supabase SQL Editor.",
      );
    }
    if (error.code === "PGRST205") {
      throw new Error("Tables not found. Run supabase/schema.sql in the Supabase SQL Editor.");
    }
    throw new Error(`config_version read failed: ${error.message}`);
  }
  return Number(data.version);
}

async function loadSnapshot(): Promise<Snapshot> {
  const db = createAdminClient();
  const [version, settingsRes, integrationsRes] = await Promise.all([
    fetchVersion(),
    db.from("system_settings").select("key, value"),
    db
      .from("external_integrations")
      .select(
        "id, slug, name, provider, is_builtin, enabled, config, secret_ciphertext, secret_preview, last_test_status, last_test_message, last_test_details, last_tested_at, updated_at",
      )
      .order("is_builtin", { ascending: false })
      .order("created_at", { ascending: true }),
  ]);
  if (settingsRes.error) throw new Error(`system_settings read failed: ${settingsRes.error.message}`);
  if (integrationsRes.error) throw new Error(`external_integrations read failed: ${integrationsRes.error.message}`);

  const settings: Record<string, unknown> = {};
  for (const row of settingsRes.data ?? []) settings[row.key as string] = row.value;

  const now = Date.now();
  return {
    version,
    loadedAt: now,
    checkedAt: now,
    settings,
    integrations: (integrationsRes.data ?? []) as IntegrationRow[],
  };
}

async function getSnapshot(): Promise<Snapshot> {
  const now = Date.now();
  if (snapshot && now - snapshot.loadedAt < MAX_AGE_MS) {
    if (now - snapshot.checkedAt < VERSION_CHECK_MS) return snapshot;
    try {
      const v = await fetchVersion();
      if (snapshot && v === snapshot.version) {
        snapshot.checkedAt = Date.now();
        return snapshot;
      }
    } catch {
      // fall through to a full reload
    }
  }
  if (!inflight) {
    inflight = loadSnapshot()
      .then((s) => (snapshot = s))
      .finally(() => {
        inflight = null;
      });
  }
  return inflight;
}

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------

export async function getSettings<G extends SettingsGroup>(group: G): Promise<RuntimeSettings[G]> {
  const snap = await getSnapshot();
  const parsed = settingsSchemas[group].safeParse(snap.settings[group] ?? {});
  // Invalid stored value → fall back to schema defaults rather than crash the bot.
  return (parsed.success ? parsed.data : settingsSchemas[group].parse({})) as RuntimeSettings[G];
}

export async function getRuntimeConfig(): Promise<RuntimeSettings> {
  const [llm, embedding, slack] = await Promise.all([
    getSettings("llm"),
    getSettings("embedding"),
    getSettings("slack"),
  ]);
  return { llm, embedding, slack };
}

// ---------------------------------------------------------------------------
// Integrations
// ---------------------------------------------------------------------------

function toPublic(row: IntegrationRow): PublicIntegration {
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const { secret_ciphertext, ...rest } = row;
  return {
    ...rest,
    config: (rest.config ?? {}) as Record<string, string>,
    secret_preview: (rest.secret_preview ?? {}) as Record<string, string>,
    last_test_details: (rest.last_test_details ?? {}) as PublicIntegration["last_test_details"],
  };
}

/** Safe for the browser: no ciphertext, no plaintext — masked previews only. */
export async function listIntegrationsPublic(): Promise<PublicIntegration[]> {
  const snap = await getSnapshot();
  return snap.integrations.map(toPublic);
}

async function findRow(idOrSlug: string): Promise<IntegrationRow | undefined> {
  const snap = await getSnapshot();
  return snap.integrations.find((r) => r.id === idOrSlug || r.slug === idOrSlug);
}

export async function getIntegration(idOrSlug: string): Promise<PublicIntegration | null> {
  const row = await findRow(idOrSlug);
  return row ? toPublic(row) : null;
}

/** Decrypted secret fields for an integration (server only). */
export async function getIntegrationSecrets(idOrSlug: string): Promise<Record<string, string>> {
  const row = await findRow(idOrSlug);
  if (!row?.secret_ciphertext) return {};
  return decryptJson<Record<string, string>>(row.secret_ciphertext, integrationAad(row.id));
}

/** Convenience for built-ins, e.g. await getSecret("gemini", "api_key"). Throws if missing or disabled. */
export async function getSecret(slug: Extract<ProviderType, "gemini" | "groq" | "slack">, field: string) {
  const row = await findRow(slug);
  if (!row) throw new Error(`Integration "${slug}" not found`);
  if (!row.enabled) throw new Error(`Integration "${slug}" is disabled in Admin → Settings`);
  const value = (await getIntegrationSecrets(slug))[field];
  if (!value) throw new Error(`Integration "${slug}" has no "${field}" configured`);
  return value;
}

/**
 * Resolves an LLM settings provider id to a callable target (server only).
 * Custom providers must be enabled, keyed, and point at a public https host.
 */
export async function resolveLlmTarget(provider: string): Promise<LlmTarget> {
  if (provider === "gemini" || provider === "groq") {
    return { kind: provider, apiKey: await getSecret(provider, "api_key"), label: provider === "gemini" ? "Gemini" : "Groq" };
  }
  const id = customLlmId(provider);
  const row = id ? await findRow(id) : undefined;
  if (!row || row.provider !== "openai_compatible") throw new Error("Custom LLM provider not found — pick another in Admin → Settings");
  if (!row.enabled) throw new Error(`"${row.name}" is disabled in Admin → Settings`);
  const apiKey = (await getIntegrationSecrets(row.id)).api_key;
  if (!apiKey) throw new Error(`"${row.name}" has no API key configured`);
  const baseUrl = normalizeLlmBaseUrl((row.config as Record<string, string>).base_url ?? "");
  await assertPublicUrl(baseUrl); // SSRF guard: re-checked at call time (DNS can change)
  return { kind: "openai_compatible", apiKey, baseUrl, label: row.name };
}

/** Raw encrypted blob for internal merge-on-save (server only). */
export async function getIntegrationCiphertext(id: string): Promise<string | null> {
  const { data, error } = await createAdminClient()
    .from("external_integrations")
    .select("secret_ciphertext")
    .eq("id", id)
    .maybeSingle();
  if (error) throw new Error(error.message);
  return (data?.secret_ciphertext as string | null) ?? null;
}
