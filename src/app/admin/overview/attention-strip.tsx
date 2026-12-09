import Link from "next/link";
import { buttonStyles, cn } from "@/components/ui";
import type { Overview } from "@/lib/overview-core";

const TONE = {
  error: { box: "border-red-400/40 bg-red-500/[0.08]", dot: "bg-red-400 shadow-[0_0_10px_rgba(248,113,113,0.9)]", text: "text-red-100" },
  warn: { box: "border-amber-400/40 bg-amber-400/[0.07]", dot: "bg-amber-400 shadow-[0_0_10px_rgba(251,191,36,0.8)]", text: "text-amber-50" },
} as const;

/** Top-of-page "what needs you now". Fixed, app-written text only — never error details. */
export function AttentionStrip({ items }: { items: Overview["attention"] }) {
  if (items.length === 0) {
    return (
      <section aria-label="Status" className="flex items-center gap-3 rounded-2xl border border-emerald-400/25 bg-emerald-400/[0.06] px-4 py-3">
        <span className="h-2.5 w-2.5 shrink-0 rounded-full bg-emerald-400 shadow-[0_0_10px_rgba(52,211,153,0.9)]" aria-hidden="true" />
        <p className="text-sm text-emerald-50">All systems running — nothing needs your attention right now.</p>
      </section>
    );
  }
  return (
    <section aria-label="Needs your attention" className="space-y-2">
      {items.map((a) => {
        const t = TONE[a.tone];
        return (
          <div key={a.id} role={a.tone === "error" ? "alert" : "status"} className={cn("flex flex-wrap items-center gap-3 rounded-2xl border px-4 py-3", t.box)}>
            <span className={cn("h-2.5 w-2.5 shrink-0 rounded-full", t.dot)} aria-hidden="true" />
            <p className={cn("min-w-0 flex-1 text-sm font-medium", t.text)}>{a.text}</p>
            <Link href={a.href} className={buttonStyles(a.tone === "error" ? "primary" : "secondary", "shrink-0")}>
              {a.cta} →
            </Link>
          </div>
        );
      })}
    </section>
  );
}
