"use client";

import { useState } from "react";
import { Button, Card, CardHeader, Field, Input, Notice, Select } from "@/components/ui";
import { GENERIC_CUSTOM_TYPES, PROVIDERS, type CustomProviderType, type PublicIntegration } from "@/lib/settings-schema";
import { createIntegration } from "./actions";
import { IntegrationCard } from "./integration-card";
import { useServerAction } from "./use-action";

export function IntegrationsSection({ integrations }: { integrations: PublicIntegration[] }) {
  const builtins = integrations.filter((i) => i.is_builtin);
  const custom = integrations.filter((i) => !i.is_builtin && i.provider !== "openai_compatible");

  return (
    <div className="space-y-4">
      <div>
        <h2 className="text-lg font-semibold">Integrations</h2>
        <p className="text-sm text-muted">Save first, then use “Test connection”. Disabled integrations are never used at runtime.</p>
      </div>
      {builtins.map((i) => (
        <IntegrationCard key={i.id} integration={i} />
      ))}

      <div className="flex items-end justify-between gap-3 pt-4">
        <div>
          <h3 className="text-base font-semibold">Custom integrations (REST API)</h3>
          <p className="text-sm text-muted">External databases, REST APIs and webhooks — add as many as you need.</p>
        </div>
      </div>
      {custom.length === 0 && <Empty>No custom integrations yet.</Empty>}
      {custom.map((i) => (
        <IntegrationCard key={i.id} integration={i} />
      ))}
      <AddIntegration types={GENERIC_CUSTOM_TYPES} />
    </div>
  );
}

export function LlmProvidersSection({ integrations }: { integrations: PublicIntegration[] }) {
  const llms = integrations.filter((i) => i.provider === "openai_compatible");
  return (
    <div className="space-y-4">
      <div>
        <h2 className="text-lg font-semibold">Custom LLM Providers</h2>
        <p className="text-sm text-muted">
          Any OpenAI-compatible <span className="font-mono">/chat/completions</span> API — NVIDIA NIM, OpenRouter, Together…
          Enabled providers appear in the AI models dropdowns above.
        </p>
      </div>
      {llms.length === 0 && <Empty>No custom LLM providers yet.</Empty>}
      {llms.map((i) => (
        <IntegrationCard key={i.id} integration={i} />
      ))}
      <AddIntegration types={["openai_compatible"]} addLabel="+ Add LLM provider" namePlaceholder="e.g. NVIDIA NIM" />
    </div>
  );
}

function Empty({ children }: { children: React.ReactNode }) {
  return (
    <p className="rounded-2xl border border-dashed border-border-strong bg-white/[0.02] px-4 py-6 text-center text-sm text-muted">
      {children}
    </p>
  );
}

function AddIntegration({
  types,
  addLabel = "+ Add integration",
  namePlaceholder = "e.g. Events CRM database",
}: {
  types: readonly CustomProviderType[];
  addLabel?: string;
  namePlaceholder?: string;
}) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [provider, setProvider] = useState<CustomProviderType>(types[0]);
  const { pending, status, run } = useServerAction();

  if (!open) {
    return (
      <Button variant="secondary" onClick={() => setOpen(true)} className="w-full border-dashed py-3 hover:border-accent/50">
        {addLabel}
      </Button>
    );
  }

  return (
    <Card>
      <CardHeader title="New integration" description="You'll add credentials on the card after it's created." />
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          run(
            () => createIntegration({ name, provider }),
            () => {
              setName("");
              setOpen(false);
            },
          );
        }}
      >
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Display name" htmlFor={`new-name-${types[0]}`}>
            <Input
              id={`new-name-${types[0]}`}
              required
              maxLength={80}
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={namePlaceholder}
              autoFocus
            />
          </Field>
          {types.length > 1 && (
            <Field label="Type" htmlFor="new-provider" help={PROVIDERS[provider].description}>
              <Select id="new-provider" value={provider} onChange={(e) => setProvider(e.target.value as CustomProviderType)}>
                {types.map((p) => (
                  <option key={p} value={p}>
                    {PROVIDERS[p].label}
                  </option>
                ))}
              </Select>
            </Field>
          )}
        </div>
        {status && <Notice kind={status.kind}>{status.text}</Notice>}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={() => setOpen(false)}>
            Cancel
          </Button>
          <Button type="submit" disabled={pending}>
            {pending ? "Adding…" : "Add"}
          </Button>
        </div>
      </form>
    </Card>
  );
}
