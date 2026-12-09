import Link from "next/link";
import { Card, CardHeader, Chip, cn } from "@/components/ui";
import type { Overview, PulseStatus } from "@/lib/overview-core";
import { timeAgo } from "./time-ago";

const STATUS: Record<PulseStatus, [string, string]> = {
  replied: ["replied", "bg-emerald-400/10 text-emerald-300 ring-emerald-400/35"],
  human: ["team replied", "bg-sky-400/10 text-sky-300 ring-sky-400/35"],
  escalated: ["escalated", "bg-amber-400/10 text-amber-300 ring-amber-400/35"],
  waiting: ["waiting", "bg-accent/10 text-violet-200 ring-accent/35"],
  skipped: ["skipped", "bg-white/[0.04] text-muted ring-border"],
  failed: ["failed", "bg-red-400/10 text-red-300 ring-red-400/40"],
};

/** Latest Slack questions. Message text is untrusted → plain React text only; no error details are ever loaded. */
export function SlackPulse({ items, now, slackOn }: { items: Overview["slackRecent"]; now: number; slackOn: boolean }) {
  return (
    <Card className="flex h-full flex-col">
      <CardHeader
        title="Recent Slack activity"
        right={
          <Link href="/admin/logs" className="text-brand-gradient text-sm font-medium hover:brightness-125">
            View all logs →
          </Link>
        }
      />
      {items.length === 0 ? (
        <p className="flex flex-1 items-center justify-center rounded-xl border border-dashed border-border-strong bg-white/[0.02] px-4 py-6 text-center text-sm text-muted">
          {slackOn ? "No Slack questions yet — they'll show up here as the team asks." : "The Slack bot is switched off."}
        </p>
      ) : (
        <ul className="divide-y divide-border">
          {items.map((m) => {
            const [label, cls] = STATUS[m.status];
            return (
              <li key={m.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2.5 sm:flex-nowrap">
                <Chip className="w-[70px] justify-center">{m.where}</Chip>
                <span className="order-first min-w-0 basis-full truncate text-sm sm:order-none sm:basis-auto sm:flex-1" title={m.preview}>
                  {m.preview}
                </span>
                <span className={cn("shrink-0 rounded-full px-2 py-0.5 font-mono text-[11px] font-medium tracking-wide uppercase ring-1 ring-inset", cls)}>{label}</span>
                <span className="text-xs whitespace-nowrap text-muted sm:w-[70px] sm:text-right">{timeAgo(m.created_at, now)}</span>
              </li>
            );
          })}
        </ul>
      )}
    </Card>
  );
}
