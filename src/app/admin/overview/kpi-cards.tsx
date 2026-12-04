import Link from "next/link";
import { Card, cn } from "@/components/ui";
import { compact, pct, type Count, type Overview } from "@/lib/overview-core";

/**
 * Four stat tiles (dataviz: label · semibold sans value · plain-language context; tech tags as muted subtext).
 * Source-type split uses a thin segmented bar with a swatch per row — palette validated for the dark surface
 * (#8b5cf6 / #0ea5c6 / #e0559b, CVD ΔE 7.4 → rows carry labels + figures as the secondary encoding).
 */

const PART_COLORS = { manual: "#8b5cf6", text_file: "#0ea5c6", voice_note: "#e0559b" } as const;
const PART_LABELS = { manual: "Pasted text", text_file: "Text files", voice_note: "Voice notes" } as const;

function Tile({ label, children, footer, active }: { label: string; children: React.ReactNode; footer?: React.ReactNode; active?: boolean }) {
  return (
    <Card active={active} className="flex flex-col gap-3 p-4">
      <p className="text-xs font-medium text-muted">{label}</p>
      <div className="flex-1 space-y-2.5">{children}</div>
      {footer && <div className="border-t border-border pt-2.5 text-xs">{footer}</div>}
    </Card>
  );
}

function Value({ n, unit }: { n: Count; unit: string }) {
  return (
    <p className="flex items-baseline gap-1.5">
      <span className="text-3xl font-semibold tracking-tight tabular-nums">{compact(n)}</span>
      <span className="text-sm text-muted">{n === null ? "unavailable" : unit}</span>
    </p>
  );
}

function Tech({ children }: { children: React.ReactNode }) {
  return <p className="font-mono text-[10.5px] leading-4 text-muted/80">{children}</p>;
}

function KnowledgeTile({ kb }: { kb: Overview["kb"] }) {
  const ready = pct(kb.indexed, kb.total);
  if (kb.total === 0) {
    return (
      <Tile label="Knowledge base" footer={<Link href="/admin/knowledge" className="text-brand-gradient font-medium">Add your first source →</Link>}>
        <Value n={0} unit="sources" />
        <p className="text-xs text-muted">Nothing added yet — paste text, upload a .txt or a voice note.</p>
      </Tile>
    );
  }
  return (
    <Tile
      label="Knowledge base"
      active={Boolean(kb.inFlight)}
      footer={
        <Link href="/admin/knowledge" className="text-brand-gradient font-medium hover:brightness-125">
          Open knowledge base →
        </Link>
      }
    >
      <Value n={kb.total} unit={kb.total === 1 ? "source" : "sources"} />
      <div>
        <div
          className="h-1.5 overflow-hidden rounded-full bg-accent/15"
          role="meter"
          aria-label="Sources ready to answer"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={ready}
        >
          <div className="bg-brand-gradient h-full rounded-full" style={{ width: `${ready}%` }} />
        </div>
        <p className="mt-1.5 text-xs text-muted">
          <span className="text-foreground tabular-nums">{compact(kb.indexed)}</span> ready to answer
        </p>
      </div>
      <p className="text-xs text-muted">
        <span className="tabular-nums">{compact(kb.inFlight)}</span> in progress ·{" "}
        <span className={cn("tabular-nums", kb.failed ? "font-medium text-red-300" : "")}>{compact(kb.failed)}</span> failed
      </p>
    </Tile>
  );
}

function MemoryTile({ vectors }: { vectors: Overview["vectors"] }) {
  const parts = (["manual", "text_file", "voice_note"] as const).map((k) => ({ k, n: vectors.byType[k] }));
  const sum = parts.reduce((s, p) => s + (p.n ?? 0), 0);
  return (
    <Tile label="Searchable memory" footer={<Tech>{`${vectors.dims}d vectors · ${vectors.model}`}</Tech>}>
      <Value n={vectors.total} unit="memory chunks" />
      {sum > 0 && (
        <div className="flex h-2 gap-0.5 overflow-hidden rounded-full" role="img" aria-label={parts.map((p) => `${PART_LABELS[p.k]} ${p.n ?? 0}`).join(", ")}>
          {parts
            .filter((p) => p.n)
            .map((p) => (
              <div key={p.k} title={`${PART_LABELS[p.k]}: ${p.n}`} style={{ flexGrow: p.n ?? 0, background: PART_COLORS[p.k] }} />
            ))}
        </div>
      )}
      <ul className="space-y-1 text-xs">
        {parts.map((p) => (
          <li key={p.k} className="flex items-center gap-2">
            <span className="h-2 w-2 rounded-sm" style={{ background: PART_COLORS[p.k] }} aria-hidden="true" />
            <span className="flex-1 text-muted">{PART_LABELS[p.k]}</span>
            <span className="tabular-nums">{compact(p.n)}</span>
          </li>
        ))}
      </ul>
    </Tile>
  );
}

function RulesTile({ rules }: { rules: Overview["rules"] }) {
  return (
    <Tile
      label="Rules"
      active={Boolean(rules.pending)}
      footer={
        <Link href="/admin/knowledge" className="text-brand-gradient font-medium hover:brightness-125">
          {rules.pending ? "Review pending rules →" : "Open rules →"}
        </Link>
      }
    >
      <Value n={rules.approved} unit="approved" />
      <p className="text-xs text-muted">
        <span className={cn("tabular-nums", rules.pending ? "font-medium text-amber-300" : "text-foreground")}>{compact(rules.pending)}</span>{" "}
        waiting for review
      </p>
      <p className="text-xs leading-relaxed text-muted">Short, checkable rules the assistant follows once you approve them.</p>
    </Tile>
  );
}

function PersonaTile({ persona }: { persona: Overview["persona"] }) {
  return (
    <Tile
      label="Persona & live updates"
      footer={
        <span className="flex flex-wrap gap-3">
          <Link href="/admin/persona" className="text-brand-gradient font-medium hover:brightness-125">
            Edit persona →
          </Link>
          <Link href="/admin/updates" className="text-brand-gradient font-medium hover:brightness-125">
            Live updates →
          </Link>
        </span>
      }
    >
      <p className="truncate text-lg font-semibold tracking-tight" title={persona.name ?? undefined}>
        {persona.name ?? "No active persona"}
      </p>
      <ul className="space-y-1 text-xs text-muted">
        <li>
          {persona.version !== null ? `Version ${persona.version} · ` : ""}
          <span className="text-foreground tabular-nums">{persona.guardrails}</span> guardrails
        </li>
        <li>
          <span className="text-foreground tabular-nums">{persona.liveUpdates}</span> live {persona.liveUpdates === 1 ? "update" : "updates"} active
        </li>
      </ul>
    </Tile>
  );
}

export function KpiCards({ o }: { o: Overview }) {
  return (
    <section aria-label="Key numbers" className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
      <KnowledgeTile kb={o.kb} />
      <MemoryTile vectors={o.vectors} />
      <RulesTile rules={o.rules} />
      <PersonaTile persona={o.persona} />
    </section>
  );
}
