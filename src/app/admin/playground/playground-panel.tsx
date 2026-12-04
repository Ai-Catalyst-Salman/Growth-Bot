"use client";

import { useState, type FormEvent, type ReactNode } from "react";
import { Button, Card, CardHeader, Chip, Field, Input, Notice, Textarea, cn } from "@/components/ui";
import { MAX_QUESTION, MAX_TOP_K, MIN_SIMILARITY, TOP_K, type Citation, type RagResult } from "@/lib/rag/schema";
import { send } from "@/lib/send";

const pct = (n: number) => `${Math.round(n * 100)}%`;

export function PlaygroundPanel() {
  const [question, setQuestion] = useState("");
  const [asked, setAsked] = useState("");
  const [topK, setTopK] = useState(TOP_K);
  const [minSim, setMinSim] = useState(MIN_SIMILARITY);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<RagResult | null>(null);

  async function ask(e?: FormEvent) {
    e?.preventDefault();
    const q = question.trim();
    if (q.length < 3 || busy) return;
    setBusy(true);
    setError(null);
    try {
      const out = await send<RagResult>("/api/admin/rag/test", "POST", { question: q, topK, minSimilarity: minSim });
      setResult(out.data ?? null);
      setAsked(q);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Request failed");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader title="Ask a test question" description="Ctrl/⌘ + Enter to send." />
        <form onSubmit={ask} className="space-y-4">
          <Field label="Question" htmlFor="pg-question" help={`${question.length}/${MAX_QUESTION}`}>
            <Textarea
              id="pg-question"
              rows={3}
              maxLength={MAX_QUESTION}
              value={question}
              placeholder="e.g. Vendor ko advance kitne din mein dena hai?"
              onChange={(e) => setQuestion(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) void ask();
              }}
            />
          </Field>
          <details className="rounded-xl border border-border bg-white/[0.02] px-4 py-3 text-sm">
            <summary className="cursor-pointer text-muted">Advanced retrieval</summary>
            <div className="mt-3 grid gap-4 sm:grid-cols-2">
              <Field label={`Top-k chunks (1–${MAX_TOP_K})`} htmlFor="pg-topk">
                <Input id="pg-topk" type="number" min={1} max={MAX_TOP_K} value={topK} onChange={(e) => setTopK(Math.min(MAX_TOP_K, Math.max(1, Number(e.target.value) || TOP_K)))} />
              </Field>
              <Field label="Min similarity (0.3–0.9)" htmlFor="pg-sim">
                <Input
                  id="pg-sim"
                  type="number"
                  step={0.05}
                  min={0.3}
                  max={0.9}
                  value={minSim}
                  onChange={(e) => setMinSim(Math.min(0.9, Math.max(0.3, Number(e.target.value) || MIN_SIMILARITY)))}
                />
              </Field>
            </div>
          </details>
          <div className="flex justify-end">
            <Button type="submit" disabled={busy || question.trim().length < 3}>
              {busy ? "Thinking…" : "Ask"}
            </Button>
          </div>
        </form>
        {error && (
          <div className="mt-4">
            <Notice kind="error">{error}</Notice>
          </div>
        )}
      </Card>

      {result && <ResultView q={asked} r={result} />}
    </div>
  );
}

function ResultView({ q, r }: { q: string; r: RagResult }) {
  return (
    <>
      <Card>
        <CardHeader title="Response preview" description="As it would appear in the Slack thread." />
        <div className="space-y-3">
          <Bubble who="Teammate">{q}</Bubble>
          <Bubble who="Brain OS" bot>
            {r.answer}
          </Bubble>
        </div>
        <div className="mt-4 flex flex-wrap gap-2 text-xs">
          <Chip tone="accent">{r.modelUsed ?? "no model call"}</Chip>
          {r.usedFallback && <Flag>Fallback model used</Flag>}
          {r.escalated && <Flag>Escalated</Flag>}
          <Chip>{r.matchedRulesCount} rules</Chip>
          <Chip>{r.debug.chunks.length} chunks</Chip>
          <Chip>{(r.latencyMs / 1000).toFixed(1)}s</Chip>
        </div>
        {r.citations.length > 0 && (
          <div className="mt-4">
            <p className="mb-2 text-xs font-medium text-muted uppercase">Cited</p>
            <ChunkList items={r.citations} />
          </div>
        )}
      </Card>

      <Card>
        <CardHeader title="What was retrieved" description="Exactly what the model saw as reference." />
        <details open className="mb-4">
          <summary className="cursor-pointer text-sm font-medium">Approved rules sent ({r.debug.rules.length})</summary>
          {r.debug.rules.length ? (
            <ol className="mt-2 space-y-1 text-sm">
              {r.debug.rules.map((x, i) => (
                <li key={x.id} className="flex gap-2">
                  <span className="font-mono text-xs text-muted">R{i + 1}</span>
                  {x.priority === "high" && <Flag>HIGH</Flag>}
                  <span className="min-w-0 break-words">{x.title}</span>
                </li>
              ))}
            </ol>
          ) : (
            <p className="mt-2 text-sm text-muted">No approved rules.</p>
          )}
        </details>
        <details open>
          <summary className="cursor-pointer text-sm font-medium">Knowledge chunks ({r.debug.chunks.length})</summary>
          <div className="mt-2">
            {r.debug.chunks.length ? <ChunkList items={r.debug.chunks} /> : <p className="text-sm text-muted">No chunk passed the similarity threshold.</p>}
          </div>
        </details>
      </Card>
    </>
  );
}

function Bubble({ who, bot, children }: { who: string; bot?: boolean; children: ReactNode }) {
  return (
    <div className={cn("rounded-xl border px-4 py-3", bot ? "border-accent/30 bg-accent/5" : "border-border bg-white/[0.02]")}>
      <p className="mb-1 text-xs font-semibold text-muted">{who}</p>
      <p className="text-sm break-words whitespace-pre-wrap">{children}</p>
    </div>
  );
}

function Flag({ children }: { children: ReactNode }) {
  return <span className="rounded-full bg-amber-400/10 px-2 py-0.5 text-xs text-amber-300 ring-1 ring-amber-400/35">{children}</span>;
}

function ChunkList({ items }: { items: Citation[] }) {
  return (
    <ul className="space-y-2">
      {items.map((c) => (
        <li key={c.ref} className="rounded-lg border border-border bg-white/[0.02] p-3 text-sm">
          <div className="mb-1 flex flex-wrap items-center gap-2 text-xs text-muted">
            <span className="font-mono">{c.ref}</span>
            <span className="min-w-0 truncate">{c.sourceTitle ?? "Untitled source"}</span>
            <span className="ml-auto font-mono">{pct(c.similarity)}</span>
          </div>
          <p className="break-words whitespace-pre-wrap text-foreground/80">{c.snippet}</p>
        </li>
      ))}
    </ul>
  );
}
