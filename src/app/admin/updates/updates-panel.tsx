"use client";

import { useState, type FormEvent } from "react";
import { Button, Card, CardHeader, Chip, Field, Input, Notice, Select, Textarea, Toggle, cn } from "@/components/ui";
import { HOUR_MS, MAX_EXPIRY_MS, MIN_EXPIRY_MS, updateStatus, type LiveUpdate, type UpdatePriority, type UpdateStatus } from "@/lib/updates/schema";
import { send } from "@/lib/send";

type Draft = { title: string; body: string; priority: UpdatePriority; expires: string };

const STATUS_STYLE: Record<UpdateStatus, string> = {
  active: "bg-emerald-400/10 text-emerald-300 ring-emerald-400/35",
  scheduled: "bg-accent/10 text-violet-200 ring-accent/30",
  off: "bg-white/[0.04] text-muted ring-border",
  expired: "bg-amber-400/10 text-amber-300 ring-amber-400/35",
};

/** ISO → value for <input type="datetime-local"> in the browser's time zone. */
function toLocalInput(ms: number): string {
  const d = new Date(ms);
  return new Date(ms - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}

// Fixed zone so server and browser render the same text (no hydration mismatch).
const fmt = (iso: string) =>
  new Date(iso).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) + " IST";

export function UpdatesPanel({ initial }: { initial: LiveUpdate[] }) {
  const [updates, setUpdates] = useState(initial);
  const [notice, setNotice] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [adding, setAdding] = useState(false); // forms open only on click → their browser-local times never SSR
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now()); // refreshed after every change

  async function act(id: string, url: string, method: "POST" | "PATCH" | "DELETE", body?: unknown) {
    setBusyId(id);
    setNotice(null);
    try {
      const out = await send(url, method, body);
      setUpdates((await send<LiveUpdate[]>("/api/admin/updates", "GET")).data ?? []);
      setNow(Date.now());
      setNotice({ kind: "ok", text: out.message ?? "Done" });
      setEditing(null);
      setAdding(false);
      setConfirmDelete(null);
    } catch (err) {
      setNotice({ kind: "error", text: err instanceof Error ? err.message : "Request failed" });
    } finally {
      setBusyId(null);
    }
  }

  return (
    <Card>
      <CardHeader
        title="Updates"
        description="Newest facts the bot should mention — e.g. venue change, vendor delay, today's deadline."
        right={
          <Button variant="secondary" className="px-3 py-1.5 text-xs" onClick={() => setAdding((v) => !v)}>
            {adding ? "Close" : "+ New update"}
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
          <UpdateForm
            initial={{ title: "", body: "", priority: "normal", expires: toLocalInput(now + 24 * HOUR_MS) }}
            submitLabel="Publish update"
            busy={busyId === "new"}
            onCancel={() => setAdding(false)}
            onSubmit={(d) => act("new", "/api/admin/updates", "POST", d)}
          />
        </div>
      )}

      {updates.length === 0 ? (
        <p className="rounded-xl border border-dashed border-border-strong bg-white/[0.02] px-4 py-6 text-center text-sm text-muted">No live updates yet.</p>
      ) : (
        <ul className="divide-y divide-border">
          {updates.map((u) => {
            const working = busyId === u.id;
            const url = `/api/admin/updates/${u.id}`;
            const status = updateStatus(u, now);
            if (editing === u.id) {
              const exp = u.expires_at ? Date.parse(u.expires_at) : 0;
              return (
                <li key={u.id} className="py-4">
                  <UpdateForm
                    initial={{
                      title: u.title,
                      body: u.body,
                      priority: u.priority,
                      expires: toLocalInput(exp > now + MIN_EXPIRY_MS ? exp : now + 24 * HOUR_MS),
                    }}
                    submitLabel="Save update"
                    busy={working}
                    onCancel={() => setEditing(null)}
                    onSubmit={(d) => act(u.id, url, "PATCH", { action: "edit", ...d })}
                  />
                </li>
              );
            }
            return (
              <li key={u.id} className={cn("space-y-2 py-4", status === "expired" && "opacity-70")}>
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className={cn("rounded-md px-1.5 py-0.5 font-mono text-[11px] uppercase ring-1 ring-inset", STATUS_STYLE[status])}>{status}</span>
                  {u.priority === "high" && <Chip tone="accent">high</Chip>}
                  <span className="min-w-0 flex-1 truncate font-medium" title={u.title}>
                    {u.title}
                  </span>
                  {status !== "expired" && (
                    <Toggle
                      label={<span className="sr-only">Visible to the bot</span>}
                      checked={u.is_active}
                      disabled={working}
                      onChange={(v) => act(u.id, url, "PATCH", { action: "toggle", is_active: v })}
                    />
                  )}
                </div>
                <p className="text-sm leading-relaxed whitespace-pre-line text-foreground/85">{u.body}</p>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-xs text-muted">
                    {u.expires_at ? `${status === "expired" ? "Expired" : "Expires"} ${fmt(u.expires_at)}` : "No expiry (legacy)"} · added {fmt(u.created_at)}
                  </p>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Button variant="secondary" className="px-2.5 py-1 text-xs" disabled={working} onClick={() => setEditing(u.id)}>
                      {status === "expired" ? "Edit & extend" : "Edit"}
                    </Button>
                    {confirmDelete === u.id ? (
                      <>
                        <Button variant="danger" className="px-2.5 py-1 text-xs" disabled={working} onClick={() => act(u.id, url, "DELETE")}>
                          {working ? "Deleting…" : "Yes, delete"}
                        </Button>
                        <Button variant="ghost" className="px-2 py-1 text-xs" onClick={() => setConfirmDelete(null)}>
                          Cancel
                        </Button>
                      </>
                    ) : (
                      <Button variant="ghost" className="px-2.5 py-1 text-xs" disabled={working} onClick={() => setConfirmDelete(u.id)}>
                        Delete
                      </Button>
                    )}
                  </div>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </Card>
  );
}

function UpdateForm({
  initial,
  submitLabel,
  busy,
  onSubmit,
  onCancel,
}: {
  initial: Draft;
  submitLabel: string;
  busy: boolean;
  onSubmit: (d: { title: string; body: string; priority: UpdatePriority; expires_at: string }) => void;
  onCancel: () => void;
}) {
  const [d, setD] = useState(initial);
  const [error, setError] = useState<string | null>(null);
  const [range] = useState(() => ({ min: toLocalInput(Date.now() + MIN_EXPIRY_MS), max: toLocalInput(Date.now() + MAX_EXPIRY_MS) }));

  function submit(e: FormEvent) {
    e.preventDefault();
    const t = new Date(d.expires).getTime();
    if (Number.isNaN(t)) return setError("Pick an expiry date and time");
    setError(null);
    onSubmit({ title: d.title, body: d.body, priority: d.priority, expires_at: new Date(t).toISOString() });
  }

  return (
    <form onSubmit={submit} className="space-y-3">
      <Field label="Title" htmlFor="u-title">
        <Input id="u-title" required maxLength={120} value={d.title} onChange={(e) => setD({ ...d, title: e.target.value })} />
      </Field>
      <Field label="Details" htmlFor="u-body" help={`${d.body.length}/1000`}>
        <Textarea id="u-body" required rows={3} minLength={3} maxLength={1000} value={d.body} onChange={(e) => setD({ ...d, body: e.target.value })} />
      </Field>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Priority" htmlFor="u-priority">
          <Select id="u-priority" value={d.priority} onChange={(e) => setD({ ...d, priority: e.target.value as UpdatePriority })}>
            <option value="normal">Normal</option>
            <option value="high">High</option>
          </Select>
        </Field>
        <Field label="Expires" htmlFor="u-expires" help="1 hour – 30 days from now">
          <Input
            id="u-expires"
            type="datetime-local"
            required
            min={range.min}
            max={range.max}
            value={d.expires}
            onChange={(e) => setD({ ...d, expires: e.target.value })}
          />
        </Field>
      </div>
      {error && <Notice kind="error">{error}</Notice>}
      <div className="flex justify-end gap-2">
        <Button type="button" variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
        <Button type="submit" disabled={busy}>
          {busy ? "Saving…" : submitLabel}
        </Button>
      </div>
    </form>
  );
}
