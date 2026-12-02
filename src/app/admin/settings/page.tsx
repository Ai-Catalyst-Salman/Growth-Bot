import { Suspense } from "react";
import { requireAdmin } from "@/lib/auth";
import { getRuntimeConfig, listIntegrationsPublic } from "@/lib/config";
import { ModelSettingsForm } from "./model-settings-form";
import { SlackSettingsForm } from "./slack-settings-form";
import { IntegrationsSection } from "./integrations-section";

export default function SettingsPage() {
  return (
    <div className="space-y-8">
      <header>
        <p className="font-mono text-[11px] tracking-[0.14em] text-muted uppercase">Configuration</p>
        <h1 className="mt-1 text-2xl font-semibold tracking-tight">
          <span className="text-brand-gradient">Settings &amp; Integrations</span>
        </h1>
        <p className="mt-1 text-sm text-muted">
          Changes are saved to Supabase and take effect immediately — no redeploy. Secrets are encrypted with AES-256-GCM
          and only masked previews are ever sent to your browser.
        </p>
      </header>
      <Suspense fallback={<SettingsSkeleton />}>
        <SettingsContent />
      </Suspense>
    </div>
  );
}

async function SettingsContent() {
  await requireAdmin();
  const [cfg, integrations] = await Promise.all([getRuntimeConfig(), listIntegrationsPublic()]);
  const byslug = (s: string) => integrations.find((i) => i.slug === s);
  const gemini = byslug("gemini")?.last_test_details;
  const groq = byslug("groq")?.last_test_details;

  return (
    <>
      <ModelSettingsForm
        llm={cfg.llm}
        embedding={cfg.embedding}
        modelOptions={{
          gemini: gemini?.models ?? [],
          groq: groq?.models ?? [],
          embedding: gemini?.embedding_models ?? [],
        }}
      />
      <SlackSettingsForm slack={cfg.slack} />
      <IntegrationsSection integrations={integrations} />
    </>
  );
}

function SettingsSkeleton() {
  return (
    <div className="space-y-6">
      {[0, 1, 2].map((i) => (
        <div key={i} className="glass h-56 animate-pulse rounded-2xl" />
      ))}
    </div>
  );
}
