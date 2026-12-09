import Link from "next/link";
import { Card, CardHeader, Chip } from "@/components/ui";
import type { Overview } from "@/lib/overview-core";
import { StatusPill } from "../knowledge/status-pill";
import { timeAgo } from "./time-ago";

const TYPE_LABEL = { manual: "Paste", text_file: "Text file", voice_note: "Voice note" } as const;

/** Latest knowledge sources. Titles are untrusted user content → rendered as plain React text only. */
export function ActivityFeed({ recent, now }: { recent: Overview["recent"]; now: number }) {
  return (
    <Card className="flex h-full flex-col">
      <CardHeader
        title="Recent knowledge activity"
        right={
          <Link href="/admin/knowledge" className="text-brand-gradient text-sm font-medium hover:brightness-125">
            View all →
          </Link>
        }
      />
      {recent.length === 0 ? (
        <p className="flex flex-1 items-center justify-center rounded-xl border border-dashed border-border-strong bg-white/[0.02] px-4 py-6 text-center text-sm text-muted">
          No knowledge added yet.
        </p>
      ) : (
        <ul className="divide-y divide-border">
          {recent.map((r) => (
            <li key={r.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2.5 sm:flex-nowrap">
              <Chip className="w-[74px] justify-center">{TYPE_LABEL[r.source_type] ?? r.source_type}</Chip>
              {/* Phones: title on its own full-width line first; metadata wraps beneath it. */}
              <span className="order-first min-w-0 basis-full truncate text-sm font-medium sm:order-none sm:basis-auto sm:flex-1" title={r.title}>
                {r.title}
              </span>
              <StatusPill status={r.status} />
              <span className="text-xs text-muted tabular-nums sm:w-[72px] sm:text-right">
                {r.status === "indexed" ? `${r.chunk_count} ${r.chunk_count === 1 ? "chunk" : "chunks"}` : "—"}
              </span>
              <span className="text-xs whitespace-nowrap text-muted sm:w-[70px] sm:text-right">{timeAgo(r.created_at, now)}</span>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}
