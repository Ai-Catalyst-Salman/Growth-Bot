"use client";

import { useState, type FormEvent } from "react";
import { Button, Card, CardHeader, Chip, Field, Input, Notice, Select, Textarea } from "@/components/ui";
import { LANGUAGE_STYLES, MAX_GUARDRAILS, type LanguageStyle, type Persona } from "@/lib/persona/schema";
import { ApiError, send } from "@/lib/send";

type Rail = { key: number; text: string };
type Draft = Omit<Persona, "guardrails" | "version" | "updated_at"> & { guardrails: Rail[] };

let seq = 0; // stable React keys for guardrail rows (reorder-safe)
const rail = (text: string): Rail => ({ key: seq++, text });
const toDraft = (p: Persona): Draft => ({ ...p, guardrails: p.guardrails.map(rail) });

const STYLE_LABEL: Record<LanguageStyle, string> = { hinglish: "Hinglish (Roman script)", english: "English" };

export function PersonaPanel({ initial, initialPreview }: { initial: Persona; initialPreview: string }) {
  const [draft, setDraft] = useState<Draft>(() => toDraft(initial));
  const [version, setVersion] = useState(initial.version);
  const [preview, setPreview] = useState(initialPreview);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const [stale, setStale] = useState(false);

  const set = <K extends keyof Draft>(k: K, v: Draft[K]) => setDraft((d) => ({ ...d, [k]: v }));
  const setRails = (fn: (r: Rail[]) => Rail[]) => setDraft((d) => ({ ...d, guardrails: fn(d.guardrails) }));
  const move = (i: number, by: -1 | 1) =>
    setRails((r) => {
      const out = [...r];
      [out[i], out[i + by]] = [out[i + by], out[i]];
      return out;
    });

  async function reload() {
    const out = await send<{ persona: Persona | null; preview: string | null }>("/api/admin/persona", "GET");
    if (!out.data?.persona) throw new Error("No active persona found");
    setDraft(toDraft(out.data.persona));
    setVersion(out.data.persona.version);
    setPreview(out.data.preview ?? "");
    setStale(false);
  }

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setNotice(null);
    try {
      const { name, role, tone, language_style, system_prompt, escalation_rule, fallback_message } = draft;
      const out = await send("/api/admin/persona", "PUT", {
        version,
        name,
        role: role ?? "",
        tone: tone ?? "",
        language_style,
        system_prompt,
        guardrails: draft.guardrails.map((g) => g.text),
        escalation_rule: escalation_rule ?? "",
        fallback_message: fallback_message ?? "",
      });
      await reload();
      setNotice({ kind: "ok", text: out.message ?? "Saved" });
    } catch (err) {
      setStale(err instanceof ApiError && err.status === 409);
      setNotice({ kind: "error", text: err instanceof Error ? err.message : "Save failed" });
    } finally {
      setBusy(false);
    }
  }

  async function onReload() {
    setBusy(true);
    try {
      await reload();
      setNotice({ kind: "ok", text: "Loaded the latest version — your unsaved edits were discarded" });
    } catch (err) {
      setNotice({ kind: "error", text: err instanceof Error ? err.message : "Reload failed" });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader title="Persona" description="Saved edits reach the bot on its next config refresh." right={<Chip tone="accent">v{version}</Chip>} />
        {notice && (
          <div className="mb-4 flex flex-wrap items-center gap-2">
            <Notice kind={notice.kind}>{notice.text}</Notice>
            {stale && (
              <Button variant="secondary" className="px-3 py-1.5 text-xs" disabled={busy} onClick={onReload}>
                Reload latest
              </Button>
            )}
          </div>
        )}
        <form onSubmit={onSubmit} className="space-y-5">
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Name" htmlFor="p-name">
              <Input id="p-name" required maxLength={60} value={draft.name} onChange={(e) => set("name", e.target.value)} />
            </Field>
            <Field label="Role" htmlFor="p-role" help="e.g. Growth Head's assistant at Kahani Events">
              <Input id="p-role" maxLength={120} value={draft.role ?? ""} onChange={(e) => set("role", e.target.value)} />
            </Field>
            <Field label="Language style" htmlFor="p-style">
              <Select id="p-style" value={draft.language_style} onChange={(e) => set("language_style", e.target.value as LanguageStyle)}>
                {LANGUAGE_STYLES.map((s) => (
                  <option key={s} value={s}>
                    {STYLE_LABEL[s]}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Tone" htmlFor="p-tone" help="e.g. warm, helpful, concise">
              <Input id="p-tone" maxLength={120} value={draft.tone ?? ""} onChange={(e) => set("tone", e.target.value)} />
            </Field>
          </div>

          <Field label="Core instructions" htmlFor="p-prompt" help={`${draft.system_prompt.length}/4000 · never paste API keys or tokens here`}>
            <Textarea id="p-prompt" required rows={6} minLength={20} maxLength={4000} value={draft.system_prompt} onChange={(e) => set("system_prompt", e.target.value)} />
          </Field>

          <fieldset className="space-y-2">
            <legend className="mb-1.5 text-sm font-medium text-foreground/90">
              Guardrails <span className="font-mono text-xs text-muted">({draft.guardrails.length}/{MAX_GUARDRAILS} · order = priority)</span>
            </legend>
            <ol className="space-y-2">
              {draft.guardrails.map((g, i) => (
                <li key={g.key} className="flex items-center gap-1.5">
                  <span className="w-5 shrink-0 text-right font-mono text-xs text-muted">{i + 1}.</span>
                  <Input
                    aria-label={`Guardrail ${i + 1}`}
                    required
                    minLength={3}
                    maxLength={300}
                    value={g.text}
                    onChange={(e) => setRails((r) => r.map((x) => (x.key === g.key ? { ...x, text: e.target.value } : x)))}
                  />
                  <Button type="button" variant="ghost" className="px-2 py-1 text-xs" aria-label={`Move guardrail ${i + 1} up`} disabled={i === 0} onClick={() => move(i, -1)}>
                    ↑
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    className="px-2 py-1 text-xs"
                    aria-label={`Move guardrail ${i + 1} down`}
                    disabled={i === draft.guardrails.length - 1}
                    onClick={() => move(i, 1)}
                  >
                    ↓
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    className="px-2 py-1 text-xs"
                    aria-label={`Remove guardrail ${i + 1}`}
                    disabled={draft.guardrails.length === 1}
                    onClick={() => setRails((r) => r.filter((x) => x.key !== g.key))}
                  >
                    ✕
                  </Button>
                </li>
              ))}
            </ol>
            <Button
              type="button"
              variant="secondary"
              className="px-3 py-1.5 text-xs"
              disabled={draft.guardrails.length >= MAX_GUARDRAILS}
              onClick={() => setRails((r) => [...r, rail("")])}
            >
              + Add guardrail
            </Button>
          </fieldset>

          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Escalation rule" htmlFor="p-esc" help="When to hand over to a human, and to whom">
              <Textarea id="p-esc" rows={3} maxLength={400} value={draft.escalation_rule ?? ""} onChange={(e) => set("escalation_rule", e.target.value)} />
            </Field>
            <Field label="Fallback message" htmlFor="p-fallback" help="Sent when the answer isn't in the knowledge base">
              <Textarea id="p-fallback" rows={3} maxLength={300} value={draft.fallback_message ?? ""} onChange={(e) => set("fallback_message", e.target.value)} />
            </Field>
          </div>

          <div className="flex justify-end">
            <Button type="submit" disabled={busy}>
              {busy ? "Saving…" : "Save persona"}
            </Button>
          </div>
        </form>
      </Card>

      <Card>
        <CardHeader title="Compiled prompt preview" description="Exactly what the bot receives (saved version + active live updates). Contains no keys or settings." />
        <pre className="max-h-[28rem] overflow-auto rounded-xl border border-border bg-black/30 p-4 font-mono text-xs leading-relaxed whitespace-pre-wrap text-foreground/85">
          {preview}
        </pre>
      </Card>
    </div>
  );
}
