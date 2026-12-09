"use client";

import { useEffect, useState } from "react";
import { Button, Card, CardHeader, Chip, Input, Notice, Select, cn } from "@/components/ui";
import { send } from "@/lib/send";
import {
  EVENT_SOURCES,
  EVENT_STATUSES,
  SOURCE_LABEL,
  STATUS_LABEL,
  type EventSource,
  type EventStatus,
  type PlatformEvent,
} from "@/lib/platform-logs/core";

type Result = { events: PlatformEvent[]; unavailable: EventSource[] };

const STATUS_DOT: Record<EventStatus, string> = {
  ok: "bg-emerald-400",
  error: "bg-rose-400",
  pending: "bg-amber-300",
  skipped: "bg-slate-500",
};

export function PlatformLogsPanel() {
  const [source, setSource] = useState<EventSource | "">("");
  const [status, setStatus] = useState<EventStatus | "">("");
  const [q, setQ] = useState("");
  const [query, setQuery] = useState("");
  const [result, setResult] = useState<Result | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [reload, setReload] = useState(0);

  // Debounce typing so search doesn't fire a request per keystroke.
  useEffect(() => {
    const t = setTimeout(() => setQuery(q.trim()), 300);
    return () => clearTimeout(t);
  }, [q]);

  useEffect(() => {
    let live = true;
    const p = new URLSearchParams();
    if (source) p.set("source", source);
    if (status) p.set("status", status);
    if (query) p.set("q", query);
    send<Result>(`/api/admin/platform-logs?${p}`, "GET")
      .then((out) => {
        if (!live) return;
        setResult(out.data ?? { events: [], unavailable: [] });
        setLoadError(null);
      })
      .catch((err: Error) => live && setLoadError(err.message));
    return () => {
      live = false;
    };
  }, [source, status, query, reload]);

  const filtered = !!(source || status || query);

  return (
    <Card>
      <CardHeader
        title="Events"
        description="Newest first. Times are your local time."
        right={
          <Button variant="secondary" className="px-3 py-1.5 text-xs" onClick={() => setReload((n) => n + 1)}>
            Refresh
          </Button>
        }
      />
      <div className="mb-4 grid gap-2 sm:grid-cols-[1fr_auto_auto]">
        <Input aria-label="Search events" placeholder="Search where, action or summary…" maxLength={100} value={q} onChange={(e) => setQ(e.target.value)} />
        <Select aria-label="Filter by source" value={source} onChange={(e) => setSource(e.target.value as EventSource | "")}>
          <option value="">All sources</option>
          {EVENT_SOURCES.map((s) => (
            <option key={s} value={s}>
              {SOURCE_LABEL[s]}
            </option>
          ))}
        </Select>
        <Select aria-label="Filter by status" value={status} onChange={(e) => setStatus(e.target.value as EventStatus | "")}>
          <option value="">All statuses</option>
          {EVENT_STATUSES.map((s) => (
            <option key={s} value={s}>
              {STATUS_LABEL[s]}
            </option>
          ))}
        </Select>
      </div>

      {result?.unavailable.length ? (
        <Notice kind="info">Couldn&apos;t load: {result.unavailable.map((s) => SOURCE_LABEL[s]).join(", ")}. Showing the rest.</Notice>
      ) : null}

      {loadError ? (
        <Notice kind="error">{loadError}</Notice>
      ) : result === null ? (
        <div className="h-24 animate-pulse rounded-xl bg-white/[0.03]" aria-busy="true" />
      ) : !result.events.length ? (
        <p className="rounded-xl border border-dashed border-border-strong bg-white/[0.02] px-4 py-6 text-center text-sm text-muted">
          {filtered ? "No events match these filters." : "Nothing has run yet. Slack answers, uploads and connection tests will show up here."}
        </p>
      ) : (
        <ul className="divide-y divide-border">
          {result.events.map((e) => (
            <li key={e.id} className="py-3">
              <details className="group">
                <summary className="flex cursor-pointer list-none flex-col gap-1.5 [&::-webkit-details-marker]:hidden">
                  <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted">
                    <span aria-hidden="true" className={cn("h-2 w-2 shrink-0 rounded-full", STATUS_DOT[e.status])} />
                    <Chip tone={e.status === "error" ? "accent" : "default"}>{STATUS_LABEL[e.status]}</Chip>
                    <Chip>{SOURCE_LABEL[e.source]}</Chip>
                    <span className="font-mono">{e.where}</span>
                    <span>· {new Date(e.at).toLocaleString()}</span>
                  </div>
                  <p className="text-sm">
                    <span className="font-medium">{e.action}</span>
                    <span className="text-muted"> — </span>
                    <span className="text-foreground/85">{e.summary}</span>
                  </p>
                </summary>
                <div className="mt-2 space-y-2 border-l-2 border-accent/40 pl-3 text-xs">
                  {e.detail && <p className="leading-relaxed whitespace-pre-wrap text-foreground/85">{e.detail}</p>}
                  <dl className="flex flex-wrap gap-x-4 gap-y-1 text-muted">
                    {e.meta.map(([k, v]) => (
                      <div key={k} className="flex gap-1">
                        <dt>{k}:</dt>
                        <dd className="font-mono text-foreground/80">{v}</dd>
                      </div>
                    ))}
                    <div className="flex gap-1">
                      <dt>Ref:</dt>
                      <dd className="font-mono text-foreground/60">{e.id}</dd>
                    </div>
                  </dl>
                </div>
              </details>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}
