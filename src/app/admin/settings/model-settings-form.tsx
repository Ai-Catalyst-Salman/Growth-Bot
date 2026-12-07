"use client";

import { useState } from "react";
import { Button, Card, CardHeader, Field, Input, Notice, Select } from "@/components/ui";
import type { EmbeddingSettings, LlmSettings } from "@/lib/settings-schema";
import { saveSettings } from "./actions";
import { useServerAction } from "./use-action";

type CustomProvider = { value: string; name: string; enabled: boolean; models: string[] };

type Props = {
  llm: LlmSettings;
  embedding: EmbeddingSettings;
  modelOptions: { gemini: string[]; groq: string[]; embedding: string[] };
  customProviders: CustomProvider[];
};

/** Built-ins + enabled custom providers; a selected-but-disabled/deleted one stays visible so it isn't silently swapped. */
function ProviderOptions({ custom, selected }: { custom: CustomProvider[]; selected: string }) {
  const known = new Set(["none", "gemini", "groq", ...custom.map((c) => c.value)]);
  return (
    <>
      <option value="gemini">Gemini</option>
      <option value="groq">Groq</option>
      {custom
        .filter((c) => c.enabled || c.value === selected)
        .map((c) => (
          <option key={c.value} value={c.value}>
            {c.name}
            {c.enabled ? "" : " (disabled)"}
          </option>
        ))}
      {!known.has(selected) && <option value={selected}>Deleted provider</option>}
    </>
  );
}

export function ModelSettingsForm({ llm: initialLlm, embedding: initialEmb, modelOptions, customProviders }: Props) {
  const [llm, setLlm] = useState(initialLlm);
  const [emb, setEmb] = useState(initialEmb);
  const llmAction = useServerAction();
  const embAction = useServerAction();

  const optionsFor = (p: string) =>
    p === "groq"
      ? modelOptions.groq
      : p === "gemini"
        ? modelOptions.gemini
        : (customProviders.find((c) => c.value === p)?.models ?? []);
  const noLists = !modelOptions.gemini.length && !modelOptions.groq.length;
  /** Switching provider pre-fills its first model when the current one doesn't belong to it. */
  const pickModel = (p: string, current: string) => {
    const opts = optionsFor(p);
    return opts.length && !opts.includes(current) ? opts[0] : current;
  };

  return (
    <Card>
      <CardHeader
        title="AI models"
        description="Pick the active chat model, fallback and embedding model. Run “Test connection” on Gemini/Groq below to load the model lists."
      />

      <datalist id="models-primary">
        {optionsFor(llm.provider).map((m) => (
          <option key={m} value={m} />
        ))}
      </datalist>
      <datalist id="models-fallback">
        {optionsFor(llm.fallback_provider).map((m) => (
          <option key={m} value={m} />
        ))}
      </datalist>
      <datalist id="models-embedding">
        {modelOptions.embedding.map((m) => (
          <option key={m} value={m} />
        ))}
      </datalist>

      <form
        className="space-y-5"
        onSubmit={(e) => {
          e.preventDefault();
          llmAction.run(() => saveSettings("llm", llm));
        }}
      >
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Chat provider" htmlFor="llm-provider">
            <Select
              id="llm-provider"
              value={llm.provider}
              onChange={(e) => setLlm({ ...llm, provider: e.target.value, model: pickModel(e.target.value, llm.model) })}
            >
              <ProviderOptions custom={customProviders} selected={llm.provider} />
            </Select>
          </Field>
          <Field label="Chat model" htmlFor="llm-model">
            <Input
              id="llm-model"
              list="models-primary"
              value={llm.model}
              onChange={(e) => setLlm({ ...llm, model: e.target.value })}
              className="font-mono"
              required
            />
          </Field>
          <Field label="Fallback provider" htmlFor="llm-fb-provider" help="Used if the primary call fails.">
            <Select
              id="llm-fb-provider"
              value={llm.fallback_provider}
              onChange={(e) =>
                setLlm({ ...llm, fallback_provider: e.target.value, fallback_model: pickModel(e.target.value, llm.fallback_model) })
              }
            >
              <option value="none">None</option>
              <ProviderOptions custom={customProviders} selected={llm.fallback_provider} />
            </Select>
          </Field>
          <Field label="Fallback model" htmlFor="llm-fb-model">
            <Input
              id="llm-fb-model"
              list="models-fallback"
              value={llm.fallback_model}
              disabled={llm.fallback_provider === "none"}
              onChange={(e) => setLlm({ ...llm, fallback_model: e.target.value })}
              className="font-mono"
            />
          </Field>
          <Field label={`Temperature · ${llm.temperature.toFixed(2)}`} htmlFor="llm-temp">
            <input
              id="llm-temp"
              type="range"
              min={0}
              max={1.5}
              step={0.05}
              value={llm.temperature}
              onChange={(e) => setLlm({ ...llm, temperature: Number(e.target.value) })}
              className="w-full accent-[var(--accent)]"
            />
          </Field>
          <Field label="Max output tokens" htmlFor="llm-max">
            <Input
              id="llm-max"
              type="number"
              min={64}
              max={32768}
              value={llm.max_output_tokens}
              onChange={(e) => setLlm({ ...llm, max_output_tokens: Number(e.target.value) })}
            />
          </Field>
        </div>
        {noLists && <Notice kind="info">Tip: model names auto-complete after a successful Gemini/Groq connection test.</Notice>}
        {llmAction.status && <Notice kind={llmAction.status.kind}>{llmAction.status.text}</Notice>}
        <div className="flex justify-end">
          <Button type="submit" disabled={llmAction.pending}>
            {llmAction.pending ? "Saving…" : "Save chat models"}
          </Button>
        </div>
      </form>

      <hr className="my-6 border-border" />

      <form
        className="space-y-5"
        onSubmit={(e) => {
          e.preventDefault();
          embAction.run(() => saveSettings("embedding", emb));
        }}
      >
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Embedding model (Gemini)" htmlFor="emb-model">
            <Input
              id="emb-model"
              list="models-embedding"
              value={emb.model}
              onChange={(e) => setEmb({ ...emb, model: e.target.value })}
              className="font-mono"
              required
            />
          </Field>
          <Field
            label="Dimensions"
            htmlFor="emb-dims"
            help="Fixed at 768 to match the pgvector column. Switching models later needs re-embedding existing chunks."
          >
            <Input id="emb-dims" value={emb.dimensions} disabled readOnly className="font-mono" />
          </Field>
        </div>
        {embAction.status && <Notice kind={embAction.status.kind}>{embAction.status.text}</Notice>}
        <div className="flex justify-end">
          <Button type="submit" disabled={embAction.pending}>
            {embAction.pending ? "Saving…" : "Save embedding model"}
          </Button>
        </div>
      </form>
    </Card>
  );
}
