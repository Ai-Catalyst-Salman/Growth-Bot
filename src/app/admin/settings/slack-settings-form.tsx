"use client";

import { useState } from "react";
import { Button, Card, CardHeader, Field, Input, Notice, Textarea, Toggle } from "@/components/ui";
import type { SlackSettings } from "@/lib/settings-schema";
import { saveSettings } from "./actions";
import { useServerAction } from "./use-action";

function parseIds(text: string) {
  return Array.from(
    new Set(
      text
        .split(/[\s,]+/)
        .map((s) => s.trim().toUpperCase())
        .filter(Boolean),
    ),
  );
}

export function SlackSettingsForm({ slack }: { slack: SlackSettings }) {
  const [s, setS] = useState(slack);
  const [channelsText, setChannelsText] = useState(slack.allowed_channel_ids.join("\n"));
  const { pending, status, run } = useServerAction();

  return (
    <Card>
      <CardHeader title="Slack behaviour" description="How and where the bot responds. Applies on the next Slack event." />
      <form
        className="space-y-6"
        onSubmit={(e) => {
          e.preventDefault();
          run(() => saveSettings("slack", { ...s, allowed_channel_ids: parseIds(channelsText) }));
        }}
      >
        <div className="grid gap-5 rounded-xl border border-border bg-white/[0.02] p-4 sm:grid-cols-2">
          <Toggle
            checked={s.mention_enabled}
            onChange={(v) => setS({ ...s, mention_enabled: v })}
            label="Respond to @mentions"
            description="Reply when someone @mentions the bot in an allowed channel."
          />
          <Toggle
            checked={s.dm_enabled}
            onChange={(v) => setS({ ...s, dm_enabled: v })}
            label="Respond to DMs"
            description="Reply to direct messages sent to the bot."
          />
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          <Field
            label="Grace window — channels (minutes)"
            htmlFor="grace-channel"
            help="How long the bot waits in channels before replying. 0 = reply instantly."
          >
            <Input
              id="grace-channel"
              type="number"
              min={0}
              max={240}
              value={s.grace_window_channel_minutes}
              disabled={!s.mention_enabled}
              onChange={(e) => setS({ ...s, grace_window_channel_minutes: Number(e.target.value) })}
            />
          </Field>
          <Field label="Grace window — DMs (minutes)" htmlFor="grace-dm" help="Same, for direct messages.">
            <Input
              id="grace-dm"
              type="number"
              min={0}
              max={240}
              value={s.grace_window_dm_minutes}
              disabled={!s.dm_enabled}
              onChange={(e) => setS({ ...s, grace_window_dm_minutes: Number(e.target.value) })}
            />
          </Field>
        </div>

        <Field
          label="Allowed channel IDs"
          htmlFor="channels"
          help="One per line or comma-separated (e.g. C0123ABCD). Leave empty to allow every channel the bot is invited to."
        >
          <Textarea
            id="channels"
            rows={3}
            value={channelsText}
            onChange={(e) => setChannelsText(e.target.value)}
            placeholder={"C0123ABCD\nC0456EFGH"}
          />
        </Field>

        <Field label="Log channel ID (optional)" htmlFor="log-channel" help="Where the bot posts errors / audit notes.">
          <Input
            id="log-channel"
            value={s.log_channel_id}
            onChange={(e) => setS({ ...s, log_channel_id: e.target.value.trim().toUpperCase() })}
            placeholder="C0789IJKL"
            className="font-mono sm:max-w-xs"
          />
        </Field>

        <Field
          label="Growth Head Slack user ID"
          htmlFor="growth-head"
          help="If this person replies in the thread during the grace window, the bot stays quiet. Profile → ⋮ → Copy member ID."
        >
          <Input
            id="growth-head"
            value={s.growth_head_user_id}
            onChange={(e) => setS({ ...s, growth_head_user_id: e.target.value.trim().toUpperCase() })}
            placeholder="U0123ABCD"
            className="font-mono sm:max-w-xs"
          />
        </Field>

        {status && <Notice kind={status.kind}>{status.text}</Notice>}
        <div className="flex justify-end">
          <Button type="submit" disabled={pending}>
            {pending ? "Saving…" : "Save Slack settings"}
          </Button>
        </div>
      </form>
    </Card>
  );
}
