import { cn } from "@/components/ui";
import type { KnowledgeStatus } from "@/lib/knowledge/schema";

/** Source status pill — shared by the Knowledge table and the Command Center feed (server- and client-safe). */
export function StatusPill({ status }: { status: KnowledgeStatus }) {
  const map: Record<KnowledgeStatus, [string, string, string]> = {
    indexed: ["ready", "bg-emerald-400/10 text-emerald-300 ring-emerald-400/35", "bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.9)]"],
    processing: ["processing", "bg-accent/10 text-violet-200 ring-accent/35", "bg-accent-2 animate-pulse"],
    pending: ["queued", "bg-accent/10 text-violet-200 ring-accent/35", "bg-accent animate-pulse"],
    failed: ["failed", "bg-red-400/10 text-red-300 ring-red-400/40", "bg-red-400"],
  };
  const [label, cls, dot] = map[status];
  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center gap-1.5 rounded-full px-2 py-0.5 font-mono text-[11px] font-medium tracking-wide uppercase ring-1 ring-inset",
        cls,
      )}
    >
      <span className={cn("h-1.5 w-1.5 rounded-full", dot)} />
      {label}
    </span>
  );
}
