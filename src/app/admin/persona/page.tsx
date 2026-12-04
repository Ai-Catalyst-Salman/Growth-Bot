import { Suspense } from "react";
import { requireAdmin } from "@/lib/auth";
import { getPersonaWithPreview } from "@/lib/persona/deps";
import { Notice } from "@/components/ui";
import { PersonaPanel } from "./persona-panel";

export default function PersonaPage() {
  return (
    <div className="space-y-6">
      <header>
        <p className="font-mono text-[11px] tracking-[0.14em] text-muted uppercase">Persona</p>
        <h1 className="mt-1 text-2xl font-semibold tracking-tight">
          <span className="text-brand-gradient">Persona &amp; guardrails</span>
        </h1>
        <p className="mt-1 text-sm text-muted">
          Who the assistant is, how it speaks, and the rules it must never break. Every save creates a new version.
        </p>
      </header>
      <Suspense fallback={<div className="glass h-96 animate-pulse rounded-2xl" />}>
        <PersonaContent />
      </Suspense>
    </div>
  );
}

async function PersonaContent() {
  await requireAdmin();
  const { persona, preview } = await getPersonaWithPreview();
  if (!persona) return <Notice kind="error">No active persona found. Re-run supabase/schema.sql in the Supabase SQL Editor to seed one.</Notice>;
  return <PersonaPanel initial={persona} initialPreview={preview ?? ""} />;
}
