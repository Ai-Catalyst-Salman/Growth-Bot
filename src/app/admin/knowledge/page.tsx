import Link from "next/link";
import { Suspense } from "react";
import { requireAdmin } from "@/lib/auth";
import { getIntegration } from "@/lib/config";
import { createKnowledgeDeps } from "@/lib/knowledge/deps";
import { Notice } from "@/components/ui";
import { IngestPanel } from "./ingest-panel";
import { RulesPanel } from "./rules-panel";
import { SourcesTable } from "./sources-table";

export default function KnowledgePage() {
  return (
    <div className="space-y-6">
      <header>
        <p className="font-mono text-[11px] tracking-[0.14em] text-muted uppercase">Knowledge</p>
        <h1 className="mt-1 text-2xl font-semibold tracking-tight">
          <span className="text-brand-gradient">Knowledge base</span>
        </h1>
        <p className="mt-1 text-sm text-muted">
          Paste text, upload a .txt or a voice note. Each source is cleaned, split into overlapping chunks and embedded
          (768-dim) so the assistant can retrieve it.
        </p>
      </header>
      <Suspense
        fallback={
          <div className="space-y-6">
            <div className="glass h-72 animate-pulse rounded-2xl" />
            <div className="glass h-48 animate-pulse rounded-2xl" />
          </div>
        }
      >
        <KnowledgeContent />
      </Suspense>
    </div>
  );
}

async function KnowledgeContent() {
  await requireAdmin();
  const [sources, gemini, groq] = await Promise.all([createKnowledgeDeps().list(), getIntegration("gemini"), getIntegration("groq")]);
  const geminiOn = Boolean(gemini?.enabled);
  const groqOn = Boolean(groq?.enabled);

  return (
    <div className="space-y-6">
      {!geminiOn && (
        <Notice kind="error">
          Embeddings need Google Gemini switched on.{" "}
          <Link href="/admin/settings" className="font-medium underline underline-offset-2">
            Open Settings &amp; Integrations
          </Link>
          , turn Gemini on and Save.
        </Notice>
      )}
      <IngestPanel geminiOn={geminiOn} groqOn={groqOn} />
      <SourcesTable sources={sources} />
      <RulesPanel version={sources.map((s) => s.rules_extracted_at ?? "").join("|")} />
    </div>
  );
}
