import { Suspense } from "react";
import { requireAdmin } from "@/lib/auth";
import { listUpdates } from "@/lib/updates/deps";
import { UpdatesPanel } from "./updates-panel";

export default function UpdatesPage() {
  return (
    <div className="space-y-6">
      <header>
        <p className="font-mono text-[11px] tracking-[0.14em] text-muted uppercase">Live updates</p>
        <h1 className="mt-1 text-2xl font-semibold tracking-tight">
          <span className="text-brand-gradient">Live updates</span>
        </h1>
        <p className="mt-1 text-sm text-muted">
          Short-lived operational notes (1 hour – 30 days). The bot only sees updates that are on and not expired. Permanent
          info belongs in Knowledge base rules.
        </p>
      </header>
      <Suspense fallback={<div className="glass h-72 animate-pulse rounded-2xl" />}>
        <UpdatesContent />
      </Suspense>
    </div>
  );
}

async function UpdatesContent() {
  await requireAdmin();
  return <UpdatesPanel initial={await listUpdates()} />;
}
