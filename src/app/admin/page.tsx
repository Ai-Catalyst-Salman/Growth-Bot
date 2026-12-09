import Link from "next/link";
import { Suspense } from "react";
import { requireAdminOrOutage } from "@/lib/auth";
import { isOutageError } from "@/lib/auth-errors";
import { redactSecrets } from "@/lib/api-core";
import { getOverview, type OverviewData } from "@/lib/overview";
import { getUsage } from "@/lib/usage";
import type { Usage } from "@/lib/usage-core";
import { buttonStyles } from "@/components/ui";
import { ActivityFeed } from "./overview/activity-feed";
import { AttentionStrip } from "./overview/attention-strip";
import { SlackPulse } from "./overview/slack-pulse";
import { KpiCards } from "./overview/kpi-cards";
import { IntegrationsCard, RuntimeCard } from "./overview/ops-cards";
import { OutageCard } from "./overview/outage-card";
import { StageStrip } from "./overview/stage-strip";
import { UsageCard } from "./overview/usage-card";

export default function CommandCenter() {
  return (
    <div className="space-y-6">
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="font-mono text-[11px] tracking-[0.14em] text-muted uppercase">Retrieval console</p>
          <h1 className="mt-1 text-2xl font-semibold tracking-tight">
            <span className="text-brand-gradient">Command Center</span>
          </h1>
          <p className="mt-1 text-sm text-muted">Growth Head Brain OS · what the assistant knows and how it&apos;s running, live.</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Link href="/admin/knowledge" className={buttonStyles("primary")}>
            + Add Knowledge
          </Link>
          <Link href="/admin/playground" className={buttonStyles("secondary")}>
            Test playground
          </Link>
          <Link href="/admin/settings" className={buttonStyles("secondary")}>
            Manage Integrations
          </Link>
        </div>
      </header>
      <Suspense fallback={<Skeleton />}>
        <CommandCenterContent />
      </Suspense>
    </div>
  );
}

async function CommandCenterContent() {
  const admin = await requireAdminOrOutage();
  if (admin === "unavailable") return <OutageCard />;

  let o: OverviewData;
  let usage: Usage;
  try {
    // getUsage never throws — its failures become "unavailable" inside the card.
    [o, usage] = await Promise.all([getOverview(), getUsage()]);
  } catch (err) {
    // Only a real outage gets the outage card; setup errors / bugs go to error.tsx with their cause.
    if (!isOutageError(err)) throw err;
    console.error("[overview]", redactSecrets(err instanceof Error ? `${err.name}: ${err.message}` : String(err)));
    return <OutageCard />;
  }
  const slackOn = Boolean(o.integrations.find((i) => i.slug === "slack")?.enabled);
  return (
    <div className="space-y-6">
      <AttentionStrip items={o.attention} />
      <KpiCards o={o} />
      <StageStrip stages={o.stages} />
      <div className="grid items-stretch gap-4 lg:grid-cols-2">
        <SlackPulse items={o.slackRecent} now={o.asOf} slackOn={slackOn} />
        <ActivityFeed recent={o.recent} now={o.asOf} />
      </div>
      <div className="grid items-stretch gap-4 lg:grid-cols-3">
        <div className="lg:col-span-2">
          <UsageCard usage={usage} />
        </div>
        <IntegrationsCard integrations={o.integrations} />
      </div>
      <RuntimeCard runtime={o.runtime} slack={o.slack} />
    </div>
  );
}

function Skeleton() {
  return (
    <div className="space-y-6" aria-busy="true" aria-label="Loading command center">
      <div className="glass h-12 animate-pulse rounded-2xl" />
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {[0, 1, 2, 3].map((i) => (
          <div key={i} className="glass h-44 animate-pulse rounded-2xl" />
        ))}
      </div>
      <div className="glass h-24 animate-pulse rounded-2xl" />
      <div className="grid gap-4 lg:grid-cols-2">
        <div className="glass h-52 animate-pulse rounded-2xl" />
        <div className="glass h-52 animate-pulse rounded-2xl" />
      </div>
    </div>
  );
}
