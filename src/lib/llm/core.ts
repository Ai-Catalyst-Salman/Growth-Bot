import { generateJson, type LlmKind } from "../knowledge/providers.ts";
import { withFallback } from "../rules/core.ts";
import type { LlmSettings } from "../settings-schema.ts";

/** A resolved chat provider: decrypted key + endpoint. Server only — never log or return it. */
export type LlmTarget = { kind: LlmKind; apiKey: string; baseUrl?: string; label: string };

type Opts = {
  /** Maps a settings provider id ("gemini" | "groq" | "custom:<uuid>") to a target; throws if unusable. */
  resolve: (provider: string) => Promise<LlmTarget>;
  temperature: number;
  maxTokens?: number;
  timeoutMs?: number;
  attempts?: number;
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
};

/** Primary model, then the configured fallback if the primary fails (resolution errors included). */
export async function generateWithFallback(
  prompt: { system: string; user: string },
  llm: Pick<LlmSettings, "provider" | "model" | "fallback_provider" | "fallback_model">,
  o: Opts,
): Promise<{ text: string; model: string; usedFallback: boolean }> {
  const call = (provider: string, model: string, usedFallback: boolean) => async () => {
    const t = await o.resolve(provider);
    const text = await generateJson(prompt, {
      provider: t.kind,
      baseUrl: t.baseUrl,
      label: t.label,
      apiKey: t.apiKey,
      model,
      temperature: o.temperature,
      maxTokens: o.maxTokens,
      timeoutMs: o.timeoutMs,
      attempts: o.attempts,
      fetchImpl: o.fetchImpl,
      sleep: o.sleep,
    });
    return { text, model, usedFallback };
  };
  const fb = llm.fallback_provider;
  return withFallback(call(llm.provider, llm.model, false), fb !== "none" && llm.fallback_model ? call(fb, llm.fallback_model, true) : null);
}
