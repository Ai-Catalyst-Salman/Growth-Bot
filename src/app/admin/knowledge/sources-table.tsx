"use client";

import { Fragment, useEffect, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Button, Card, CardHeader, Chip, Notice, cn } from "@/components/ui";
import { SOURCE_TAG_LABELS, STALE_PROCESSING_MS, type KnowledgeSource } from "@/lib/knowledge/schema";
import { StatusPill } from "./status-pill";

const POLL_MS = 3000;

const TYPE_LABEL: Record<KnowledgeSource["source_type"], string> = { manual: "paste", text_file: "txt", voice_note: "voice" };

function formatBytes(n: number | null) {
  if (n === null) return "—";
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

function timeAgo(iso: string, now: number) {
  const s = Math.max(0, Math.round((now - Date.parse(iso)) / 1000));
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  return new Date(iso).toLocaleDateString();
}

/** A rule extraction claimed less than STALE_PROCESSING_MS ago (older ones are dead jobs). */
function isExtracting(s: KnowledgeSource, now: number) {
  return s.rules_status === "extracting" && !!s.rules_started_at && now - Date.parse(s.rules_started_at) <= STALE_PROCESSING_MS;
}

function isBusy(s: KnowledgeSource, now: number) {
  return s.status === "pending" || s.status === "processing" || isExtracting(s, now);
}

/** Mirrors startExtraction() in lib/rules/core.ts (the server re-checks). */
function canExtract(s: KnowledgeSource, now: number) {
  return s.status === "indexed" && !isExtracting(s, now);
}

/** Mirrors canReprocess() in lib/knowledge/pipeline.ts (the server re-checks). */
function canRetry(s: KnowledgeSource, now: number) {
  if (s.status === "failed") return true;
  const since = s.status === "processing" ? s.processing_started_at : s.status === "pending" ? s.updated_at : null;
  return !!since && now - Date.parse(since) > STALE_PROCESSING_MS;
}

/** Previews are cached per status, so a transcript appears once a voice note finishes. */
const previewKey = (s: KnowledgeSource) => `${s.id}:${s.status}`;

function PreviewText({ source, text, loaded }: { source: KnowledgeSource; text: string | null | undefined; loaded: boolean }) {
  if (!loaded) return <>{source.status === "pending" ? "Queued — the preview appears once processing starts." : "Loading…"}</>;
  if (!text) return <>{source.source_type === "voice_note" ? "Not transcribed yet." : "No text."}</>;
  return (
    <>
      {text}
      {text.length >= 400 && <span className="text-muted"> …</span>}
    </>
  );
}

async function callApi(url: string, method: "GET" | "POST" | "DELETE") {
  const res = await fetch(url, { method });
  const body = (await res.json().catch(() => null)) as { ok: boolean; message?: string; error?: string; data?: { preview?: string | null } } | null;
  if (!res.ok || !body?.ok) throw new Error(body?.error ?? `Request failed (HTTP ${res.status})`);
  return body;
}

export function SourcesTable({ sources }: { sources: KnowledgeSource[] }) {
  const router = useRouter();
  const [now, setNow] = useState(() => Date.now());
  const [open, setOpen] = useState<string | null>(null);
  const [previews, setPreviews] = useState<Record<string, string | null>>({});
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [status, setStatus] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const [, startTransition] = useTransition();

  const anyBusy = sources.some((s) => isBusy(s, now));

  // Poll while anything is queued/processing; also keeps relative times fresh.
  useEffect(() => {
    const id = setInterval(
      () => {
        setNow(Date.now());
        if (anyBusy) router.refresh();
      },
      anyBusy ? POLL_MS : 60_000,
    );
    return () => clearInterval(id);
  }, [anyBusy, router]);

  async function toggle(s: KnowledgeSource) {
    const next = open === s.id ? null : s.id;
    setOpen(next);
    const key = previewKey(s);
    if (next && !(key in previews) && s.status !== "pending") {
      try {
        const body = await callApi(`/api/admin/knowledge/sources/${s.id}`, "GET");
        setPreviews((p) => ({ ...p, [key]: body.data?.preview ?? null }));
      } catch (err) {
        setStatus({ kind: "error", text: err instanceof Error ? err.message : "Could not load preview" });
      }
    }
  }

  function act(id: string, url: string, method: "POST" | "DELETE") {
    setBusyId(id);
    setStatus(null);
    startTransition(async () => {
      try {
        const body = await callApi(url, method);
        setStatus({ kind: "ok", text: body.message ?? "Done" });
        setConfirmDelete(null);
        if (method === "DELETE" && open === id) setOpen(null);
        router.refresh();
      } catch (err) {
        setStatus({ kind: "error", text: err instanceof Error ? err.message : "Request failed" });
      } finally {
        setBusyId(null);
      }
    });
  }

  const indexed = sources.filter((s) => s.status === "indexed");
  const totalChunks = indexed.reduce((n, s) => n + s.chunk_count, 0);

  return (
    <Card active={anyBusy}>
      <CardHeader
        title="Sources"
        description="Everything the assistant can retrieve from. Click a row for the text / transcript preview."
        right={
          <div className="flex flex-wrap items-center gap-1.5">
            <Chip>{`${sources.length} sources`}</Chip>
            <Chip tone="accent">{`${totalChunks} chunks · 768d`}</Chip>
          </div>
        }
      />

      {status && (
        <div className="mb-4">
          <Notice kind={status.kind}>{status.text}</Notice>
        </div>
      )}

      {sources.length === 0 ? (
        <p className="rounded-2xl border border-dashed border-border-strong bg-white/[0.02] px-4 py-8 text-center text-sm text-muted">
          No sources yet — paste text, drop a .txt or upload a voice note above.
        </p>
      ) : (
        <div className="-mx-5 overflow-x-auto">
          <table className="w-full min-w-[720px] text-sm">
            <thead>
              <tr className="border-b border-border text-left font-mono text-[10px] tracking-[0.12em] text-muted uppercase">
                <th className="px-5 py-2 font-medium">Title</th>
                <th className="px-2 py-2 font-medium">Source</th>
                <th className="px-2 py-2 font-medium">Status</th>
                <th className="px-2 py-2 text-right font-medium">Chunks</th>
                <th className="px-2 py-2 text-right font-medium">Size</th>
                <th className="px-2 py-2 font-medium">Added</th>
                <th className="px-5 py-2 text-right font-medium">Actions</th>
              </tr>
            </thead>
            <tbody>
              {sources.map((s) => {
                const expanded = open === s.id;
                const working = busyId === s.id;
                return (
                  <Fragment key={s.id}>
                    <tr
                      className={cn("cursor-pointer border-b border-border/60 transition hover:bg-white/[0.03]", expanded && "bg-white/[0.03]")}
                      onClick={() => toggle(s)}
                    >
                      <td className="max-w-[280px] px-5 py-3">
                        <div className="flex items-center gap-2">
                          <Chip>{TYPE_LABEL[s.source_type]}</Chip>
                          <span className="truncate font-medium" title={s.title}>
                            {s.title}
                          </span>
                        </div>
                        {s.status === "failed" && s.error && <p className="mt-1 truncate text-xs text-red-300" title={s.error}>{s.error}</p>}
                        {isExtracting(s, now) && <p className="mt-1 text-xs text-violet-200">Finding rules…</p>}
                        {s.rules_status === "failed" && s.rules_error && (
                          <p className="mt-1 truncate text-xs text-red-300" title={s.rules_error}>
                            Rules: {s.rules_error}
                          </p>
                        )}
                      </td>
                      <td className="px-2 py-3">
                        <Chip tone="accent">{SOURCE_TAG_LABELS[s.source_tag]}</Chip>
                      </td>
                      <td className="px-2 py-3">
                        <StatusPill status={s.status} />
                      </td>
                      <td className="px-2 py-3 text-right font-mono text-xs">{s.status === "indexed" ? s.chunk_count : "—"}</td>
                      <td className="px-2 py-3 text-right font-mono text-xs text-muted">{formatBytes(s.size_bytes)}</td>
                      <td className="px-2 py-3 text-xs whitespace-nowrap text-muted">{timeAgo(s.created_at, now)}</td>
                      <td className="px-5 py-3 text-right" onClick={(e) => e.stopPropagation()}>
                        <div className="flex items-center justify-end gap-1.5">
                          {canRetry(s, now) && (
                            <Button
                              variant="secondary"
                              className="px-2.5 py-1 text-xs"
                              disabled={working}
                              onClick={() => act(s.id, `/api/admin/knowledge/sources/${s.id}/reprocess`, "POST")}
                            >
                              {working ? "…" : "Retry"}
                            </Button>
                          )}
                          {canExtract(s, now) && (
                            <Button
                              variant="secondary"
                              className="px-2.5 py-1 text-xs"
                              disabled={working}
                              title="Suggest rules from this source for review"
                              onClick={() => act(s.id, `/api/admin/knowledge/sources/${s.id}/extract-rules`, "POST")}
                            >
                              {working ? "…" : s.rules_status === "done" ? "Re-scan rules" : "Find rules"}
                            </Button>
                          )}
                          {confirmDelete === s.id ? (
                            <>
                              <Button
                                variant="danger"
                                className="px-2.5 py-1 text-xs"
                                disabled={working}
                                onClick={() => act(s.id, `/api/admin/knowledge/sources/${s.id}`, "DELETE")}
                              >
                                {working ? "Deleting…" : "Yes, delete"}
                              </Button>
                              <Button variant="ghost" className="px-2 py-1 text-xs" onClick={() => setConfirmDelete(null)}>
                                Cancel
                              </Button>
                            </>
                          ) : (
                            <Button variant="ghost" className="px-2.5 py-1 text-xs" onClick={() => setConfirmDelete(s.id)}>
                              Delete
                            </Button>
                          )}
                        </div>
                      </td>
                    </tr>
                    {expanded && (
                      <tr className="border-b border-border/60 bg-black/20">
                        <td colSpan={7} className="px-5 py-4">
                          <div className="mb-2 flex flex-wrap items-center gap-1.5">
                            <span className="font-mono text-[10px] tracking-[0.12em] text-muted uppercase">
                              {s.source_type === "voice_note" ? "Transcript" : "Preview"}
                            </span>
                            {s.metadata.original_filename && <Chip>{s.metadata.original_filename}</Chip>}
                            {typeof s.metadata.duration_s === "number" && <Chip>{`${Math.round(s.metadata.duration_s)} s`}</Chip>}
                            {s.metadata.language && <Chip>{s.metadata.language}</Chip>}
                            {s.mime_type && <Chip>{s.mime_type}</Chip>}
                          </div>
                          <p className="max-h-48 overflow-y-auto text-sm leading-relaxed whitespace-pre-wrap text-foreground/85">
                            <PreviewText source={s} text={previews[previewKey(s)]} loaded={previewKey(s) in previews} />
                          </p>
                        </td>
                      </tr>
                    )}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}
