import { cn } from "@/components/ui";
import type { Overview, StageState } from "@/lib/overview-core";

const STATE: Record<StageState, { label: string; dot: string; pill: string }> = {
  live: { label: "Live", dot: "bg-emerald-400 shadow-[0_0_10px_rgba(52,211,153,0.9)]", pill: "text-emerald-300 ring-emerald-400/35 bg-emerald-400/10" },
  attention: { label: "Needs attention", dot: "bg-amber-400 shadow-[0_0_10px_rgba(251,191,36,0.8)]", pill: "text-amber-300 ring-amber-400/35 bg-amber-400/10" },
  next: { label: "Up next", dot: "border-2 border-accent bg-transparent", pill: "text-violet-200 ring-accent/40 bg-accent/10" },
  planned: { label: "Planned", dot: "border border-border-strong bg-transparent", pill: "text-muted ring-border bg-white/[0.03]" },
};

/** Build pipeline: four stages, connected left→right on wide screens, stacked on narrow ones. */
export function StageStrip({ stages }: { stages: Overview["stages"] }) {
  return (
    <section aria-label="Build stages" className="glass rounded-2xl p-4">
      <ol className="grid gap-4 md:grid-cols-4 md:gap-0">
        {stages.map((s, i) => {
          const st = STATE[s.state];
          return (
            <li key={s.id} className="relative flex gap-3 md:flex-col md:gap-2 md:pr-4">
              {i < stages.length - 1 && (
                <span aria-hidden="true" className="absolute top-[7px] left-[14px] hidden h-px w-[calc(100%-14px)] bg-gradient-to-r from-border-strong to-border md:block" />
              )}
              <span className={cn("relative z-10 mt-0.5 h-3.5 w-3.5 shrink-0 rounded-full md:mt-0", st.dot)} aria-hidden="true" />
              <div className="min-w-0 space-y-1">
                <p className="flex flex-wrap items-center gap-2">
                  <span className="font-mono text-[10px] tracking-[0.12em] text-muted uppercase">{s.id === "D3" ? "Day 3" : `Stage ${s.id}`}</span>
                  <span className={cn("rounded-full px-1.5 py-px text-[10px] font-medium ring-1 ring-inset", st.pill)}>{st.label}</span>
                </p>
                <p className="text-sm leading-snug font-medium">{s.title}</p>
                {s.detail && <p className="text-xs text-amber-300/90">{s.detail}</p>}
                {s.tech && <p className="font-mono text-[10.5px] text-muted/80">{s.tech}</p>}
              </div>
            </li>
          );
        })}
      </ol>
    </section>
  );
}
