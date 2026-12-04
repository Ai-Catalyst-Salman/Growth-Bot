import { Suspense } from "react";
import { requireAdmin } from "@/lib/auth";
import { LogsPanel } from "./logs-panel";

export default function LogsPage() {
  return (
    <div className="space-y-6">
      <header>
        <p className="font-mono text-[11px] tracking-[0.14em] text-muted uppercase">Live</p>
        <h1 className="mt-1 text-2xl font-semibold tracking-tight">
          <span className="text-brand-gradient">Slack logs</span>
        </h1>
        <p className="mt-1 text-sm text-muted">
          Every question asked in Slack, what the bot or the Growth Head replied, and why. Use “Learn” to turn a good answer into
          a rule — it goes to the review queue, never straight into the bot.
        </p>
      </header>
      <Suspense fallback={<div className="glass h-72 animate-pulse rounded-2xl" />}>
        <LogsContent />
      </Suspense>
    </div>
  );
}

async function LogsContent() {
  await requireAdmin();
  return <LogsPanel />;
}
