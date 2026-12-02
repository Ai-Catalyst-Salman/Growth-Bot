"use client";

import { useState } from "react";
import { Button, Card, CardHeader, Field, Input, Notice, Select } from "@/components/ui";
import { CUSTOM_PROVIDER_TYPES, PROVIDERS, type CustomProviderType, type PublicIntegration } from "@/lib/settings-schema";
import { createIntegration } from "./actions";
import { IntegrationCard } from "./integration-card";
import { useServerAction } from "./use-action";

export function IntegrationsSection({ integrations }: { integrations: PublicIntegration[] }) {
  const builtins = integrations.filter((i) => i.is_builtin);
  const custom = integrations.filter((i) => !i.is_builtin);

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
          <h3 className="text-base font-semibold">Custom integrations</h3>
          <p className="text-sm text-muted">External databases, REST APIs and webhooks — add as many as you need.</p>
        </div>
      </div>
      {custom.length === 0 && (
        <p className="rounded-2xl border border-dashed border-border-strong bg-white/[0.02] px-4 py-6 text-center text-sm text-muted">
          No custom integrations yet.
        </p>
      )}
      {custom.map((i) => (
        <IntegrationCard key={i.id} integration={i} />
      ))}
      <AddIntegration />
    </div>
  );
}

function AddIntegration() {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [provider, setProvider] = useState<CustomProviderType>("postgres");
  const { pending, status, run } = useServerAction();

  if (!open) {
    return (
      <Button variant="secondary" onClick={() => setOpen(true)} className="w-full border-dashed py-3 hover:border-accent/50">
        + Add integration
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
          <Field label="Display name" htmlFor="new-name">
            <Input
              id="new-name"
              required
              maxLength={80}
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. Events CRM database"
              autoFocus
            />
          </Field>
          <Field label="Type" htmlFor="new-provider" help={PROVIDERS[provider].description}>
            <Select id="new-provider" value={provider} onChange={(e) => setProvider(e.target.value as CustomProviderType)}>
              {CUSTOM_PROVIDER_TYPES.map((p) => (
                <option key={p} value={p}>
                  {PROVIDERS[p].label}
                </option>
              ))}
            </Select>
          </Field>
        </div>
        {status && <Notice kind={status.kind}>{status.text}</Notice>}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={() => setOpen(false)}>
            Cancel
          </Button>
          <Button type="submit" disabled={pending}>
            {pending ? "Adding…" : "Add integration"}
          </Button>
        </div>
      </form>
    </Card>
  );
}
