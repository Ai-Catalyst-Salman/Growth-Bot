import Link from "next/link";
import { Card, CardHeader, Chip, StatusBadge } from "@/components/ui";
import type { Overview } from "@/lib/overview-core";

export function IntegrationsCard({ integrations }: { integrations: Overview["integrations"] }) {
  return (
    <Card className="h-full">
      <CardHeader
        title="Connected services"
        right={
          <Link href="/admin/settings" className="text-brand-gradient text-sm font-medium hover:brightness-125">
            Manage →
          </Link>
        }
      />
      <ul className="divide-y divide-border">
        {integrations.map((i) => (
          <li key={i.id} className="flex items-center justify-between gap-3 py-2.5">
            <span className="truncate text-sm">{i.name}</span>
            <StatusBadge status={i.last_test_status} off={!i.enabled} />
          </li>
        ))}
      </ul>
    </Card>
  );
}

function Row({ label, value, tech }: { label: string; value: React.ReactNode; tech?: string }) {
  return (
    <div className="grid grid-cols-[110px_1fr] items-start gap-3 py-2">
      <dt className="text-sm text-muted">{label}</dt>
      <dd className="min-w-0 space-y-0.5 text-sm">
        <div className="truncate">{value}</div>
        {tech && <p className="truncate font-mono text-[10.5px] text-muted/80">{tech}</p>}
      </dd>
    </div>
  );
}

export function RuntimeCard({ runtime, slack }: { runtime: Overview["runtime"]; slack: Overview["slack"] }) {
  const { llm, embedding } = runtime;
  return (
    <Card className="h-full">
      <CardHeader title="How the assistant runs" />
      <dl className="divide-y divide-border">
        <Row label="Answers with" value={<Chip tone="accent">{llm.model}</Chip>} tech={llm.provider} />
        <Row
          label="Backup model"
          value={llm.fallback_provider === "none" ? <span className="text-muted">None</span> : <Chip>{llm.fallback_model}</Chip>}
          tech={llm.fallback_provider === "none" ? undefined : llm.fallback_provider}
        />
        <Row label="Search model" value={<Chip>{embedding.model}</Chip>} tech="finds the right knowledge for each question" />
        <Row
          label="Slack replies"
          value={`DMs ${slack.dm ? "on" : "off"} · @mentions ${slack.mention ? "on" : "off"}`}
          tech={`waits ${slack.channelMin}m in channels / ${slack.dmMin}m in DMs${slack.handle ? ` · ${slack.handle}` : ""}`}
        />
      </dl>
    </Card>
  );
}
