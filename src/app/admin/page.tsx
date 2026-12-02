import Link from "next/link";
import { Suspense } from "react";
import { requireAdmin } from "@/lib/auth";
import { getRuntimeConfig, listIntegrationsPublic } from "@/lib/config";
import { Card, CardHeader, Chip, StatusBadge } from "@/components/ui";

export default function AdminHome() {
  return (
    <div className="space-y-6">
      <header>
        <p className="font-mono text-[11px] tracking-[0.14em] text-muted uppercase">Retrieval console</p>
        <h1 className="mt-1 text-2xl font-semibold tracking-tight">
          <span className="text-brand-gradient">Overview</span>
        </h1>
        <p className="mt-1 text-sm text-muted">Live status of your runtime configuration.</p>
      </header>
      <Suspense fallback={<div className="glass h-48 animate-pulse rounded-2xl" />}>
        <OverviewContent />
      </Suspense>
    </div>
  );
}

async function OverviewContent() {
  await requireAdmin();
  const [integrations, cfg] = await Promise.all([listIntegrationsPublic(), getRuntimeConfig()]);
  const anyConnected = integrations.some((i) => i.enabled && i.last_test_status === "ok");

  return (
    <div className="grid gap-4 md:grid-cols-2">
      <Card active={anyConnected}>
        <CardHeader
          title="Integrations"
          right={
            <Link href="/admin/settings" className="text-brand-gradient text-sm font-medium hover:brightness-125">
              Manage
            </Link>
          }
        />
        <ul className="divide-y divide-border">
          {integrations.map((i) => (
            <li key={i.id} className="flex items-center justify-between gap-3 py-2.5">
              <span className="truncate text-sm">{i.name}</span>
              <StatusBadge status={i.enabled ? i.last_test_status : "disabled"} />
            </li>
          ))}
        </ul>
      </Card>
      <Card>
        <CardHeader title="Runtime" />
        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-sm">
          <dt className="text-muted">Chat model</dt>
          <dd className="min-w-0">
            <Chip tone="accent">
              {cfg.llm.provider} / {cfg.llm.model}
            </Chip>
          </dd>
          <dt className="text-muted">Fallback</dt>
          <dd className="min-w-0">
            <Chip>{cfg.llm.fallback_provider === "none" ? "—" : `${cfg.llm.fallback_provider} / ${cfg.llm.fallback_model}`}</Chip>
          </dd>
          <dt className="text-muted">Embeddings</dt>
          <dd className="flex min-w-0 flex-wrap gap-1.5">
            <Chip>{cfg.embedding.model}</Chip>
            <Chip tone="accent">{cfg.embedding.dimensions}d vectors</Chip>
          </dd>
          <dt className="text-muted">Slack</dt>
          <dd className="font-mono text-[11px] leading-5 text-muted">
            DM {cfg.slack.dm_enabled ? "on" : "off"} · @mention {cfg.slack.mention_enabled ? "on" : "off"} · grace{" "}
            {cfg.slack.grace_window_channel_minutes}m channel / {cfg.slack.grace_window_dm_minutes}m DM
          </dd>
        </dl>
      </Card>
    </div>
  );
}
