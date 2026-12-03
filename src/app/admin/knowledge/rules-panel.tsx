"use client";

import { useEffect, useId, useState, type FormEvent } from "react";
import { Button, Card, CardHeader, Chip, Field, Input, Notice, Select, Textarea, cn } from "@/components/ui";
import { RULE_CATEGORIES, RULE_STATUSES, type Priority, type Rule, type RuleCategory, type RuleStatus } from "@/lib/rules/schema";

type Counts = Record<RuleStatus, number>;
type Draft = { title: string; rule_text: string; category: RuleCategory; priority: Priority };

const TAB_LABEL: Record<RuleStatus, string> = { pending: "Pending review", approved: "Approved", rejected: "Rejected" };

async function send(url: string, method: "GET" | "POST" | "PATCH" | "DELETE", body?: unknown) {
  const res = await fetch(url, {
    method,
    headers: body ? { "Content-Type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const out = (await res.json().catch(() => null)) as { ok: boolean; message?: string; error?: string; data?: unknown } | null;
  if (!res.ok || !out?.ok) throw new Error(out?.error ?? `Request failed (HTTP ${res.status})`);
  return out;
}

/** Review queue for extracted rules + manual rules. `version` changes when any extraction finishes → refetch. */
export function RulesPanel({ version }: { version: string }) {
  const [tab, setTab] = useState<RuleStatus>("pending");
  const [data, setData] = useState<{ rules: Rule[]; counts: Counts } | null>(null);
  const [reload, setReload] = useState(0);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const [query, setQuery] = useState("");

  useEffect(() => {
    let live = true;
    send(`/api/admin/rules?status=${tab}`, "GET")
      .then((out) => {
        if (!live) return;
        setData(out.data as { rules: Rule[]; counts: Counts });
        setLoadError(null);
      })
      .catch((err: Error) => live && setLoadError(err.message));
    return () => {
      live = false;
    };
  }, [tab, version, reload]);

  async function act(id: string, url: string, method: "POST" | "PATCH" | "DELETE", body?: unknown) {
    setBusyId(id);
    setNotice(null);
    try {
      const out = await send(url, method, body);
      setNotice({ kind: "ok", text: out.message ?? "Done" });
      setEditing(null);
      setAdding(false);
      setConfirmDelete(null);
      setReload((n) => n + 1);
    } catch (err) {
      setNotice({ kind: "error", text: err instanceof Error ? err.message : "Request failed" });
    } finally {
      setBusyId(null);
    }
  }

  const all = data?.rules ?? [];
  const q = query.trim().toLowerCase();
  // shortcut: filters the ≤200 rules loaded for this tab; move to a server ?q= if a tab outgrows that
  const rules = q ? all.filter((r) => [r.title, r.rule_text, r.category, r.source_title].some((f) => f?.toLowerCase().includes(q))) : all;

  return (
    <Card>
      <CardHeader
        title="Rules"
        description="Short, checkable rules suggested from your sources. Nothing reaches the assistant until you approve it."
        right={
          <Button variant="secondary" className="px-3 py-1.5 text-xs" onClick={() => setAdding((v) => !v)}>
            {adding ? "Close" : "+ Add rule"}
          </Button>
        }
      />

      {notice && (
        <div className="mb-4">
          <Notice kind={notice.kind}>{notice.text}</Notice>
        </div>
      )}

      {adding && (
        <div className="mb-5 rounded-xl border border-border bg-white/[0.02] p-4">
          <RuleForm
            initial={{ title: "", rule_text: "", category: "operations", priority: "high" }}
            submitLabel="Add approved rule"
            busy={busyId === "new"}
            onCancel={() => setAdding(false)}
            onSubmit={(d) => act("new", "/api/admin/rules", "POST", d)}
          />
        </div>
      )}

      <div className="mb-4 flex flex-wrap items-center gap-2">
      <div role="group" aria-label="Filter rules by status" className="flex flex-wrap gap-1.5">
        {RULE_STATUSES.map((s) => (
          <button
            key={s}
            type="button"
            aria-pressed={tab === s}
            onClick={() => {
              if (s === tab) return;
              setData(null); // never show the previous tab's rows (and buttons) under the new filter
              setEditing(null);
              setConfirmDelete(null);
              setTab(s);
            }}
            className={cn(
              "rounded-lg px-3 py-1.5 text-xs font-medium transition",
              tab === s ? "bg-white/[0.08] text-foreground ring-1 ring-border-strong" : "text-muted hover:bg-white/[0.04]",
            )}
          >
            {TAB_LABEL[s]}
            <span className="ml-1.5 font-mono text-[11px] text-muted tabular-nums">{data ? data.counts[s] : "…"}</span>
          </button>
        ))}
      </div>
      <div className="relative w-full sm:ml-auto sm:w-64">
        <Input
          type="search"
          aria-label="Search rules"
          placeholder="Search keyword, category, source…"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => e.key === "Escape" && setQuery("")}
          className="pr-8"
        />
        {query && (
          <button
            type="button"
            aria-label="Clear search"
            onClick={() => setQuery("")}
            className="absolute top-1/2 right-2 -translate-y-1/2 text-muted hover:text-foreground"
          >
            ✕
          </button>
        )}
      </div>
      </div>
      {q && data && (
        <p className="mb-2 text-xs text-muted" aria-live="polite">
          {rules.length} of {all.length} shown
        </p>
      )}

      {loadError ? (
        <div className="space-y-2">
          <Notice kind="error">Couldn&apos;t load rules: {loadError}</Notice>
          <Button variant="secondary" className="px-3 py-1.5 text-xs" onClick={() => setReload((n) => n + 1)}>
            Try again
          </Button>
        </div>
      ) : !data ? (
        <div className="h-24 animate-pulse rounded-xl bg-white/[0.03]" aria-busy="true" />
      ) : all.length === 0 ? (
        <p className="rounded-xl border border-dashed border-border-strong bg-white/[0.02] px-4 py-6 text-center text-sm text-muted">
          {tab === "pending" ? "Nothing to review. Use “Find rules” on a ready source, or add one manually." : `No ${tab} rules.`}
        </p>
      ) : rules.length === 0 ? (
        <div className="rounded-xl border border-dashed border-border-strong bg-white/[0.02] px-4 py-6 text-center text-sm text-muted">
          No rules match “{query.trim()}”.{" "}
          <button type="button" onClick={() => setQuery("")} className="text-brand-gradient font-medium hover:brightness-125">
            Clear search
          </button>
        </div>
      ) : (
        <ul className="divide-y divide-border">
          {rules.map((r) => {
            const working = busyId === r.id;
            const url = `/api/admin/rules/${r.id}`;
            if (editing === r.id) {
              return (
                <li key={r.id} className="py-4">
                  <RuleForm
                    initial={{ title: r.title, rule_text: r.rule_text, category: r.category ?? "other", priority: r.priority }}
                    submitLabel="Save & approve"
                    busy={working}
                    onCancel={() => setEditing(null)}
                    onSubmit={(d) => act(r.id, url, "PATCH", { action: "edit_approve", ...d })}
                  />
                </li>
              );
            }
            return (
              <li key={r.id} className="space-y-2 py-4">
                <div className="flex flex-wrap items-center gap-1.5">
                  {r.priority === "high" && <Chip tone="accent">high</Chip>}
                  {r.category && <Chip>{r.category}</Chip>}
                  <span className="min-w-0 flex-1 truncate font-medium" title={r.title}>
                    {r.title}
                  </span>
                </div>
                <p className="text-sm leading-relaxed text-foreground/85">{r.rule_text}</p>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="min-w-0 truncate text-xs text-muted">
                    {r.source_title ? `From “${r.source_title}”` : r.evidence ? "From a deleted source" : "Added manually"}
                  </p>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {r.status !== "approved" && (
                      <Button className="px-2.5 py-1 text-xs" disabled={working} onClick={() => act(r.id, url, "PATCH", { action: "approve" })}>
                        Approve
                      </Button>
                    )}
                    <Button variant="secondary" className="px-2.5 py-1 text-xs" disabled={working} onClick={() => setEditing(r.id)}>
                      {r.status === "approved" ? "Edit" : "Edit & approve"}
                    </Button>
                    {r.status !== "rejected" && (
                      <Button variant="ghost" className="px-2.5 py-1 text-xs" disabled={working} onClick={() => act(r.id, url, "PATCH", { action: "reject" })}>
                        Reject
                      </Button>
                    )}
                    {confirmDelete === r.id ? (
                      <>
                        <Button variant="danger" className="px-2.5 py-1 text-xs" disabled={working} onClick={() => act(r.id, url, "DELETE")}>
                          {working ? "Deleting…" : "Yes, delete"}
                        </Button>
                        <Button variant="ghost" className="px-2 py-1 text-xs" onClick={() => setConfirmDelete(null)}>
                          Cancel
                        </Button>
                      </>
                    ) : (
                      <Button variant="ghost" className="px-2.5 py-1 text-xs" disabled={working} onClick={() => setConfirmDelete(r.id)}>
                        Delete
                      </Button>
                    )}
                  </div>
                </div>
                {r.evidence && (
                  <details className="text-xs text-muted">
                    <summary className="cursor-pointer select-none hover:text-foreground">Evidence from the source</summary>
                    <blockquote className="mt-1.5 border-l-2 border-border-strong pl-3 italic">“{r.evidence}”</blockquote>
                  </details>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </Card>
  );
}

function RuleForm({
  initial,
  submitLabel,
  busy,
  onSubmit,
  onCancel,
}: {
  initial: Draft;
  submitLabel: string;
  busy: boolean;
  onSubmit: (d: Draft) => void;
  onCancel: () => void;
}) {
  const id = useId();
  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    onSubmit({
      title: String(f.get("title") ?? ""),
      rule_text: String(f.get("rule_text") ?? ""),
      category: String(f.get("category")) as RuleCategory,
      priority: String(f.get("priority")) as Priority,
    });
  }
  return (
    <form onSubmit={submit} className="space-y-3">
      <Field label="Title" htmlFor={`${id}-t`}>
        <Input id={`${id}-t`} name="title" defaultValue={initial.title} maxLength={80} required />
      </Field>
      <Field label="Rule" help="One clear, checkable instruction." htmlFor={`${id}-r`}>
        <Textarea id={`${id}-r`} name="rule_text" defaultValue={initial.rule_text} maxLength={400} rows={3} required />
      </Field>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Category" htmlFor={`${id}-c`}>
          <Select id={`${id}-c`} name="category" defaultValue={initial.category}>
            {RULE_CATEGORIES.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Priority" htmlFor={`${id}-p`}>
          <Select id={`${id}-p`} name="priority" defaultValue={initial.priority}>
            <option value="normal">normal</option>
            <option value="high">high</option>
          </Select>
        </Field>
      </div>
      <div className="flex gap-2">
        <Button type="submit" disabled={busy}>
          {busy ? "Saving…" : submitLabel}
        </Button>
        <Button type="button" variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
