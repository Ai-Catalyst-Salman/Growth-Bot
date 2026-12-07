"use client";

import { useState } from "react";
import { Button, Card, Chip, Field, Input, Notice, Select, StatusBadge, Toggle, cn } from "@/components/ui";
import { PROVIDERS, splitModels, type PublicIntegration } from "@/lib/settings-schema";
import { deleteIntegration, saveIntegration, testIntegration } from "./actions";
import { useServerAction } from "./use-action";

function initialConfig(i: PublicIntegration) {
  const out: Record<string, string> = {};
  for (const f of PROVIDERS[i.provider].configFields) out[f.key] = i.config[f.key] ?? f.defaultValue ?? "";
  return out;
}

function timeAgo(iso: string | null) {
  if (!iso) return null;
  const s = Math.round((Date.now() - new Date(iso).getTime()) / 1000);
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  return new Date(iso).toLocaleDateString();
}

export function IntegrationCard({ integration: i }: { integration: PublicIntegration }) {
  const def = PROVIDERS[i.provider];
  const [name, setName] = useState(i.name);
  const [enabled, setEnabled] = useState(i.enabled);
  const [config, setConfig] = useState(() => initialConfig(i));
  const [secrets, setSecrets] = useState<Record<string, string>>({});
  const [clear, setClear] = useState<string[]>([]);
  const [reveal, setReveal] = useState<Record<string, boolean>>({});
  const [confirmDelete, setConfirmDelete] = useState(false);
  const save = useServerAction();
  const test = useServerAction();
  const del = useServerAction();
  const isLlm = i.provider === "openai_compatible";
  const savedModels = isLlm ? splitModels(i.config.models) : [];
  const [testModel, setTestModel] = useState(savedModels[0] ?? "");
  const modelToTest = savedModels.includes(testModel) ? testModel : savedModels[0];

  const base = initialConfig(i);
  const dirty =
    name !== i.name ||
    enabled !== i.enabled ||
    clear.length > 0 ||
    Object.values(secrets).some((v) => v.trim()) ||
    Object.keys(base).some((k) => base[k] !== config[k]);

  const details = i.last_test_details as { latency_ms?: number };

  function onSave(e: React.FormEvent) {
    e.preventDefault();
    save.run(
      () =>
        saveIntegration({
          id: i.id,
          name: i.is_builtin ? undefined : name,
          enabled,
          config,
          secrets,
          clearSecrets: clear,
        }),
      () => {
        setSecrets({});
        setClear([]);
        setReveal({});
      },
    );
  }

  function onTest() {
    test.run(
      () => testIntegration(i.id, isLlm ? modelToTest : undefined),
      (res) => {
        const r = res.data;
        if (r) {
          const hint = r.ok && !i.enabled ? " · turn it on and Save to use it" : "";
          test.setStatus({ kind: r.ok ? "ok" : "error", text: `${r.message}${r.latencyMs ? ` · ${r.latencyMs} ms` : ""}${hint}` });
        }
      },
    );
  }

  return (
    <Card active={i.enabled && i.last_test_status === "ok"}>
      <form onSubmit={onSave} className="space-y-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-base font-semibold">{i.name}</h3>
              <Chip>{def.label}</Chip>
              <StatusBadge status={i.last_test_status} off={!i.enabled} />
            </div>
            <p className="mt-0.5 text-sm text-muted">{def.description}</p>
            {i.last_tested_at && (
              <p className="mt-1 font-mono text-[11px] text-muted">
                Last test {timeAgo(i.last_tested_at)}
                {details.latency_ms ? ` · ${details.latency_ms} ms` : ""}
                {i.last_test_message ? ` — ${i.last_test_message}` : ""}
              </p>
            )}
          </div>
          <div className="w-44">
            <Toggle checked={enabled} onChange={setEnabled} label={enabled ? "Enabled" : "Disabled"} />
          </div>
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          {!i.is_builtin && (
            <Field label="Display name" htmlFor={`${i.id}-name`}>
              <Input id={`${i.id}-name`} value={name} maxLength={80} onChange={(e) => setName(e.target.value)} required />
            </Field>
          )}

          {def.secretFields.map((f) => {
            const preview = i.secret_preview[f.key];
            const willClear = clear.includes(f.key);
            const id = `${i.id}-${f.key}`;
            return (
              <Field
                key={f.key}
                htmlFor={id}
                label={
                  <span className="flex items-center gap-2">
                    {f.label}
                    {!f.required && <span className="text-xs font-normal text-muted">optional</span>}
                    <Chip className="ml-auto font-normal" tone={preview ? "accent" : "default"}>{preview ? `saved: ${preview}` : "not set"}</Chip>
                  </span>
                }
                help={f.help}
              >
                <div className="flex gap-2">
                  <Input
                    id={id}
                    type={reveal[f.key] ? "text" : "password"}
                    autoComplete="new-password"
                    spellCheck={false}
                    className="font-mono"
                    placeholder={willClear ? "will be removed on save" : preview ? "Leave blank to keep current" : f.placeholder}
                    value={secrets[f.key] ?? ""}
                    disabled={willClear}
                    onChange={(e) => setSecrets({ ...secrets, [f.key]: e.target.value })}
                  />
                  {secrets[f.key] && (
                    <Button
                      type="button"
                      variant="ghost"
                      className="px-2"
                      onClick={() => setReveal({ ...reveal, [f.key]: !reveal[f.key] })}
                      aria-label={reveal[f.key] ? "Hide value" : "Show value"}
                    >
                      {reveal[f.key] ? "Hide" : "Show"}
                    </Button>
                  )}
                  {preview && (
                    <Button
                      type="button"
                      variant="ghost"
                      className={cn("px-2", willClear && "text-red-400")}
                      onClick={() => setClear(willClear ? clear.filter((k) => k !== f.key) : [...clear, f.key])}
                    >
                      {willClear ? "Undo" : "Clear"}
                    </Button>
                  )}
                </div>
              </Field>
            );
          })}

          {def.configFields.map((f) => {
            const id = `${i.id}-cfg-${f.key}`;
            if (f.key === "auth_header_name" && config.auth_type !== "header") return null;
            return (
              <Field key={f.key} label={f.label} htmlFor={id} help={f.help}>
                {f.type === "select" ? (
                  <Select id={id} value={config[f.key]} onChange={(e) => setConfig({ ...config, [f.key]: e.target.value })}>
                    {f.options?.map((o) => (
                      <option key={o} value={o}>
                        {o}
                      </option>
                    ))}
                  </Select>
                ) : (
                  <Input
                    id={id}
                    type={f.type === "url" ? "url" : "text"}
                    required={f.required}
                    placeholder={f.placeholder}
                    value={config[f.key]}
                    onChange={(e) => setConfig({ ...config, [f.key]: e.target.value })}
                  />
                )}
              </Field>
            );
          })}
        </div>

        {!i.enabled && i.last_test_status === "ok" && !dirty && !test.status && (
          <Notice kind="info">Connection works but this integration is switched off — turn it on and Save to use it.</Notice>
        )}
        {save.status && <Notice kind={save.status.kind}>{save.status.text}</Notice>}
        {test.status && <Notice kind={test.status.kind}>{test.status.text}</Notice>}
        {del.status && <Notice kind={del.status.kind}>{del.status.text}</Notice>}

        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            {!i.is_builtin &&
              (confirmDelete ? (
                <span className="flex items-center gap-2 text-sm">
                  Delete “{i.name}”?
                  <Button type="button" variant="danger" disabled={del.pending} onClick={() => del.run(() => deleteIntegration(i.id))}>
                    {del.pending ? "Deleting…" : "Yes, delete"}
                  </Button>
                  <Button type="button" variant="ghost" onClick={() => setConfirmDelete(false)}>
                    Cancel
                  </Button>
                </span>
              ) : (
                <Button type="button" variant="ghost" onClick={() => setConfirmDelete(true)}>
                  Delete
                </Button>
              ))}
          </div>
          <div className="flex items-center gap-2">
            {dirty && <span className="text-xs text-muted">Unsaved changes</span>}
            {isLlm && savedModels.length > 1 && (
              <Select
                aria-label="Model to test"
                value={modelToTest}
                onChange={(e) => setTestModel(e.target.value)}
                className="max-w-56 font-mono text-xs"
              >
                {savedModels.map((m) => (
                  <option key={m} value={m}>
                    {m}
                  </option>
                ))}
              </Select>
            )}
            <Button
              type="button"
              variant="secondary"
              onClick={onTest}
              disabled={test.pending || dirty || (isLlm && !modelToTest)}
              title={dirty ? "Save your changes first" : undefined}
            >
              {test.pending ? "Testing…" : isLlm ? "Test model" : "Test connection"}
            </Button>
            <Button type="submit" disabled={save.pending || !dirty}>
              {save.pending ? "Saving…" : "Save"}
            </Button>
          </div>
        </div>
      </form>
    </Card>
  );
}
