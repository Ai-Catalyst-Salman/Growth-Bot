import Link from "next/link";
import { Card } from "@/components/ui";

/** Shown when Supabase (auth or data) can't be reached — instead of a generic error or a login redirect. */
export function OutageCard() {
  return (
    <Card className="mx-auto max-w-lg">
      <div className="flex items-start gap-3">
        <span className="mt-1.5 h-2.5 w-2.5 shrink-0 rounded-full bg-amber-400 shadow-[0_0_10px_rgba(251,191,36,0.8)]" aria-hidden="true" />
        <div>
          <h2 className="text-base font-semibold">Can&apos;t reach Supabase right now</h2>
          <p className="mt-1 text-sm text-muted">
            The database or sign-in service didn&apos;t respond. Your data is safe — this is usually a brief network issue.
          </p>
          <Link href="/admin" className="text-brand-gradient mt-3 inline-block text-sm font-medium hover:brightness-125">
            Retry →
          </Link>
        </div>
      </div>
    </Card>
  );
}
