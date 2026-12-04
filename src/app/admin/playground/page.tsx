import { Suspense } from "react";
import { requireAdmin } from "@/lib/auth";
import { PlaygroundPanel } from "./playground-panel";

export default function PlaygroundPage() {
  return (
    <div className="space-y-6">
      <header>
        <p className="font-mono text-[11px] tracking-[0.14em] text-muted uppercase">Dry run</p>
        <h1 className="mt-1 text-2xl font-semibold tracking-tight">
          <span className="text-brand-gradient">Test playground</span>
        </h1>
        <p className="mt-1 text-sm text-muted">
          Ask what a teammate would ask in Slack. Uses the live persona, live updates, approved rules and knowledge base — nothing
          is posted to Slack or logged.
        </p>
      </header>
      <Suspense fallback={<div className="glass h-72 animate-pulse rounded-2xl" />}>
        <PlaygroundContent />
      </Suspense>
    </div>
  );
}

async function PlaygroundContent() {
  await requireAdmin();
  return <PlaygroundPanel />;
}
