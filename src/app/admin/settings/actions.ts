"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { assertAdmin } from "@/lib/auth";
import { createAdminClient } from "@/lib/supabase/admin";
import { decryptJson, encryptJson, maskSecret } from "@/lib/crypto";
import { getIntegrationCiphertext, getSettings, integrationAad, invalidateConfigCache, listIntegrationsPublic } from "@/lib/config";
import { runConnectionTest, type TestResult } from "@/lib/integrations/testers";
import { createRateLimiter } from "@/lib/rate-limit";
import { safeDbMessage, safeErrorMessage } from "@/lib/safe-error";
import {
  CUSTOM_PROVIDER_TYPES,
  PROVIDERS,
  customLlmId,
  settingsSchemas,
  toCustomLlmProvider,
  validateProviderConfig,
  type ActionResult,
  type LlmSettings,
  type ProviderType,
  type SettingsGroup,
} from "@/lib/settings-schema";

/** Thrown errors / DB errors → browser-safe messages (internals only in the server log). */
const fail = (err: unknown): { ok: false; error: string } => ({ ok: false, error: safeErrorMessage(err, "settings") });
const dbFail = (error: { message: string; code?: string }): { ok: false; error: string } => ({ ok: false, error: safeDbMessage(error, "settings") });

function done() {
  invalidateConfigCache();
  revalidatePath("/admin", "layout");
}

// ---------------------------------------------------------------------------
// System settings
// ---------------------------------------------------------------------------

export async function saveSettings(group: SettingsGroup, values: unknown): Promise<ActionResult> {
  try {
    const admin = await assertAdmin();
    if (!(group in settingsSchemas)) return { ok: false, error: "Unknown settings group" };
    const parsed = settingsSchemas[group].safeParse(values);
    if (!parsed.success) {
      return { ok: false, error: parsed.error.issues.map((i) => `${i.path.join(".") || group}: ${i.message}`).join("; ") };
    }
    if (group === "llm") {
      const llm = parsed.data as LlmSettings;
      const all = await listIntegrationsPublic();
      for (const p of [llm.provider, llm.fallback_provider]) {
        const cid = customLlmId(p);
        if (!cid) continue;
        const row = all.find((i) => i.id === cid && i.provider === "openai_compatible");
        if (!row) return { ok: false, error: "Selected custom LLM provider no longer exists" };
        if (!row.enabled) return { ok: false, error: `Enable "${row.name}" before using it` };
      }
    }
    const { error } = await createAdminClient()
      .from("system_settings")
      .upsert({ key: group, value: parsed.data, updated_by: admin.id }, { onConflict: "key" });
    if (error) return dbFail(error);
    done();
    return { ok: true, message: "Saved — live on the next request" };
  } catch (err) {
    return fail(err);
  }
}

// ---------------------------------------------------------------------------
// Integrations
// ---------------------------------------------------------------------------

const createSchema = z.object({
  name: z.string().trim().min(1, "Name is required").max(80),
  provider: z.enum(CUSTOM_PROVIDER_TYPES),
});

export async function createIntegration(input: unknown): Promise<ActionResult<{ id: string }>> {
  try {
    const admin = await assertAdmin();
    const parsed = createSchema.safeParse(input);
    if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "Invalid input" };
    const { config } = validateProviderConfig(parsed.data.provider, {});
    const { data, error } = await createAdminClient()
      .from("external_integrations")
      .insert({
        name: parsed.data.name,
        provider: parsed.data.provider,
        is_builtin: false,
        enabled: false,
        config,
        created_by: admin.id,
        updated_by: admin.id,
      })
      .select("id")
      .single();
    if (error) return dbFail(error);
    done();
    return { ok: true, message: "Integration added", data: { id: data.id as string } };
  } catch (err) {
    return fail(err);
  }
}

const saveSchema = z.object({
  id: z.uuid(),
  name: z.string().trim().min(1).max(80).optional(),
  enabled: z.boolean(),
  config: z.record(z.string(), z.string().max(500)).default({}),
  secrets: z.record(z.string(), z.string().max(4096)).default({}),
  clearSecrets: z.array(z.string()).default([]),
});

export async function saveIntegration(input: unknown): Promise<ActionResult> {
  try {
    const admin = await assertAdmin();
    const parsed = saveSchema.safeParse(input);
    if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "Invalid input" };
    const { id, name, enabled, config: rawConfig, secrets: typed, clearSecrets } = parsed.data;

    const db = createAdminClient();
    const { data: row, error: readErr } = await db
      .from("external_integrations")
      .select("id, provider, is_builtin, config")
      .eq("id", id)
      .maybeSingle();
    if (readErr) return dbFail(readErr);
    if (!row) return { ok: false, error: "Integration not found" };

    const provider = row.provider as ProviderType;
    const def = PROVIDERS[provider];

    const { config, errors } = validateProviderConfig(provider, rawConfig);
    if (errors.length) return { ok: false, error: errors.join("; ") };

    // Merge secrets: keep existing, overwrite typed fields, drop cleared ones.
    const allowed = new Set(def.secretFields.map((f) => f.key));
    const existingCt = await getIntegrationCiphertext(id);
    const merged: Record<string, string> = existingCt
      ? decryptJson<Record<string, string>>(existingCt, integrationAad(id))
      : {};
    let secretsChanged = false;
    for (const key of clearSecrets) {
      if (allowed.has(key) && key in merged) {
        delete merged[key];
        secretsChanged = true;
      }
    }
    for (const [key, value] of Object.entries(typed)) {
      const v = value.trim();
      if (!allowed.has(key) || !v) continue;
      merged[key] = v;
      secretsChanged = true;
    }

    if (enabled) {
      const missing = def.secretFields.filter((f) => f.required && !merged[f.key]).map((f) => f.label);
      if (missing.length) return { ok: false, error: `Add ${missing.join(", ")} before enabling` };
    }

    const preview: Record<string, string> = {};
    for (const [k, v] of Object.entries(merged)) preview[k] = maskSecret(v);

    const configChanged = JSON.stringify(config) !== JSON.stringify(row.config ?? {});
    const update: Record<string, unknown> = { enabled, config, updated_by: admin.id };
    if (!row.is_builtin && name) update.name = name;
    if (secretsChanged) {
      update.secret_ciphertext = Object.keys(merged).length ? encryptJson(merged, integrationAad(id)) : null;
      update.secret_preview = preview;
    }
    if (secretsChanged || configChanged) {
      update.last_test_status = "untested";
      update.last_test_message = "Changed since last test";
    }

    const { error } = await db.from("external_integrations").update(update).eq("id", id);
    if (error) return dbFail(error);
    done();
    return { ok: true, message: "Saved — encrypted and live" };
  } catch (err) {
    return fail(err);
  }
}

export async function deleteIntegration(id: string): Promise<ActionResult> {
  try {
    await assertAdmin();
    if (!z.uuid().safeParse(id).success) return { ok: false, error: "Invalid id" };
    const llm = await getSettings("llm");
    if ([llm.provider, llm.fallback_provider].includes(toCustomLlmProvider(id.toLowerCase()))) {
      return { ok: false, error: "This provider is selected in AI models — pick another chat/fallback provider first" };
    }
    const { data, error } = await createAdminClient()
      .from("external_integrations")
      .delete()
      .eq("id", id)
      .eq("is_builtin", false)
      .select("id");
    if (error) return dbFail(error);
    if (!data?.length) return { ok: false, error: "Built-in integrations can't be deleted" };
    done();
    return { ok: true, message: "Integration deleted" };
  } catch (err) {
    return fail(err);
  }
}

const testLimiter = createRateLimiter(10, 60_000);

export async function testIntegration(id: string, model?: string): Promise<ActionResult<TestResult>> {
  try {
    const admin = await assertAdmin();
    if (!z.uuid().safeParse(id).success) return { ok: false, error: "Invalid id" };
    if (model !== undefined && !z.string().max(120).safeParse(model).success) return { ok: false, error: "Invalid model" };
    if (!testLimiter.take(admin.id)) return { ok: false, error: "Too many tests — wait a minute and try again" };
    const db = createAdminClient();
    const { data: row, error } = await db
      .from("external_integrations")
      .select("id, provider, config, secret_ciphertext")
      .eq("id", id)
      .maybeSingle();
    if (error) return dbFail(error);
    if (!row) return { ok: false, error: "Integration not found" };

    const secrets = row.secret_ciphertext
      ? decryptJson<Record<string, string>>(row.secret_ciphertext as string, integrationAad(id))
      : {};
    const result = await runConnectionTest({
      provider: row.provider as ProviderType,
      config: (row.config ?? {}) as Record<string, string>,
      secrets,
      model: model || undefined,
    });

    await db
      .from("external_integrations")
      .update({
        last_test_status: result.ok ? "ok" : "error",
        last_test_message: result.message,
        last_test_details: { ...(result.details ?? {}), latency_ms: result.latencyMs },
        last_tested_at: new Date().toISOString(),
      })
      .eq("id", id);

    done();
    return { ok: true, data: result };
  } catch (err) {
    return fail(err);
  }
}
