import { Suspense } from "react";
import { requireAdmin } from "@/lib/auth";
import { PlatformLogsPanel } from "./platform-logs-panel";

export default function PlatformLogsPage() {
  return (
    <div className="space-y-6">
      <header>
        <p className="font-mono text-[11px] tracking-[0.14em] text-muted uppercase">Trace</p>
        <h1 className="mt-1 text-2xl font-semibold tracking-tight">
          <span className="text-brand-gradient">Platform logs</span>
        </h1>
        <p className="mt-1 text-sm text-muted">
          One timeline of what ran where: Slack answers, knowledge ingestion and transcription, LLM / provider connection tests, and
          admin changes. Keys and tokens are always redacted.
        </p>
      </header>
      <Suspense fallback={<div className="glass h-72 animate-pulse rounded-2xl" />}>
        <PlatformLogsContent />
      </Suspense>
    </div>
  );
}

async function PlatformLogsContent() {
  await requireAdmin();
  return <PlatformLogsPanel />;
}
