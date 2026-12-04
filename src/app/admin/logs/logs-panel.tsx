"use client";

import { useEffect, useState } from "react";
import { Button, Card, CardHeader, Chip, Notice, Select } from "@/components/ui";
import { send } from "@/lib/send";
import { LOG_STATUSES, PAGE_SIZE, unescapeSlack, type LogStatus, type SlackLog } from "@/lib/logs/schema";

const STATUS_LABEL: Record<LogStatus, string> = {
  queued: "Waiting (grace window)",
  responded: "Bot replied",
  human_handled: "Growth Head replied",
  skipped: "Skipped",
  error: "Error",
};

export function LogsPanel() {
  const [status, setStatus] = useState<LogStatus | "">("");
  const [logs, setLogs] = useState<SlackLog[] | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [reload, setReload] = useState(0);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const url = (before?: string) => {
    const p = new URLSearchParams();
    if (status) p.set("status", status);
    if (before) p.set("before", before);
    return `/api/admin/logs?${p}`;
  };

  useEffect(() => {
    let live = true;
    send<SlackLog[]>(url(), "GET")
      .then((out) => {
        if (!live) return;
        setLogs(out.data ?? []);
        setHasMore((out.data?.length ?? 0) === PAGE_SIZE);
        setLoadError(null);
      })
      .catch((err: Error) => live && setLoadError(err.message));
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [status, reload]);

  async function loadMore() {
    const last = logs?.at(-1);
    if (!last) return;
    try {
      const out = await send<SlackLog[]>(url(last.created_at), "GET");
      setLogs([...(logs ?? []), ...(out.data ?? [])]);
      setHasMore((out.data?.length ?? 0) === PAGE_SIZE);
    } catch (err) {
      setLoadError((err as Error).message);
    }
  }

  async function learn(id: string) {
    setBusyId(id);
    setNotice(null);
    try {
      const out = await send(`/api/admin/logs/${id}/learn`, "POST");
      setNotice({ kind: "ok", text: out.message ?? "Sent to review" });
      setReload((n) => n + 1);
    } catch (err) {
      setNotice({ kind: "error", text: (err as Error).message });
    } finally {
      setBusyId(null);
    }
  }

  return (
    <Card>
      <CardHeader
        title="Conversations"
        description="Newest first. Times are your local time."
        right={
          <div className="flex items-center gap-2">
            <Select aria-label="Filter by status" value={status} onChange={(e) => setStatus(e.target.value as LogStatus | "")}>
              <option value="">All statuses</option>
              {LOG_STATUSES.map((s) => (
                <option key={s} value={s}>
                  {STATUS_LABEL[s]}
                </option>
              ))}
            </Select>
            <Button variant="secondary" className="px-3 py-1.5 text-xs" onClick={() => setReload((n) => n + 1)}>
              Refresh
            </Button>
          </div>
        }
      />
      {notice && <Notice kind={notice.kind}>{notice.text}</Notice>}
      {loadError ? (
        <Notice kind="error">{loadError}</Notice>
      ) : logs === null ? (
        <div className="h-24 animate-pulse rounded-xl bg-white/[0.03]" aria-busy="true" />
      ) : !logs.length ? (
        <p className="rounded-xl border border-dashed border-border-strong bg-white/[0.02] px-4 py-6 text-center text-sm text-muted">
          No Slack conversations yet. Mention the bot in an allowed channel or DM it.
        </p>
      ) : (
        <ul className="divide-y divide-border">
          {logs.map((l) => {
            const reply = l.human_reply ?? (l.bot_response ? unescapeSlack(l.bot_response) : null);
            const canLearn = !l.learned_rule_id && !!reply && (l.status === "human_handled" || l.status === "responded");
            const sources = [...new Set(l.citations.map((c) => c.sourceTitle).filter(Boolean))];
            return (
              <li key={l.id} className="space-y-2 py-4">
                <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted">
                  <Chip tone={l.status === "human_handled" ? "accent" : "default"}>{STATUS_LABEL[l.status as LogStatus] ?? l.status}</Chip>
                  {l.escalated && <Chip>Escalated</Chip>}
                  <span>{l.trigger === "dm" ? "DM" : `#${l.channel_id ?? "?"}`}</span>
                  <span>· {new Date(l.created_at).toLocaleString()}</span>
                  {l.latency_ms != null && <span>· {(l.latency_ms / 1000).toFixed(1)}s</span>}
                  {l.model_used && <span className="font-mono">· {l.model_used}</span>}
                </div>
                <p className="text-sm font-medium whitespace-pre-wrap">{l.user_message}</p>
                {reply && (
                  <p className="border-l-2 border-accent/40 pl-3 text-sm leading-relaxed whitespace-pre-wrap text-foreground/85">
                    <span className="text-xs text-muted">{l.human_reply ? "Growth Head: " : "Bot: "}</span>
                    {reply}
                  </p>
                )}
                {(l.skip_reason || l.error) && <p className="text-xs text-muted">{l.error ?? `Skipped: ${l.skip_reason}`}</p>}
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="min-w-0 truncate text-xs text-muted">{sources.length ? `Sources: ${sources.join(", ")}` : ""}</p>
                  {l.learned_rule_id ? (
                    <span className="text-xs text-muted">Rules sent to review</span>
                  ) : (
                    canLearn && (
                      <Button variant="secondary" className="px-2.5 py-1 text-xs" disabled={busyId === l.id} onClick={() => learn(l.id)}>
                        {busyId === l.id ? "Extracting…" : "Learn / Extract rule"}
                      </Button>
                    )
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}
      {hasMore && !loadError && (
        <div className="mt-3 flex justify-center">
          <Button variant="ghost" className="px-3 py-1.5 text-xs" onClick={loadMore}>
            Load older
          </Button>
        </div>
      )}
    </Card>
  );
}
