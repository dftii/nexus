import { Workflow, TriangleAlert } from "lucide-react";
import { EmptyState } from "@/components/common/empty-state";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import { formatLongDate, formatNumber, formatRelativeTime } from "@/lib/format";
import type { ChannelOption, RuleView } from "@/server/automations";
import { botSendHint, channelLabel } from "../channels";
import { ExecutionStatusBadge, executionNote } from "./execution-status";
import { RuleControls } from "./rule-controls";

function RuleRow({
  rule,
  channels,
  now,
}: {
  rule: RuleView;
  channels: readonly ChannelOption[];
  now: Date;
}) {
  const last = rule.lastExecution;
  const config = rule.config;
  const target = config
    ? channels.find((c) => c.id === config.action.channelId)
    : undefined;
  const note = last ? executionNote(last) : null;

  return (
    <li>
      <Card>
        <CardContent className="space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            <h4 className="min-w-0 truncate font-medium">{rule.name}</h4>
            <Badge variant={rule.enabled ? "default" : "secondary"}>
              {rule.enabled ? "Enabled" : "Paused"}
            </Badge>
            {config ? null : <Badge variant="destructive">Invalid</Badge>}
          </div>

          {config ? (
            <p className="text-sm text-muted-foreground">
              When at least{" "}
              <strong className="font-medium text-foreground">
                {formatNumber(config.trigger.threshold)}
              </strong>{" "}
              messages are recorded in a UTC day{" "}
              {config.trigger.channelId
                ? `in ${channelLabel(channels, config.trigger.channelId)}`
                : "in any channel"}
              , post a message in{" "}
              <strong className="font-medium text-foreground">
                {channelLabel(channels, config.action.channelId)}
              </strong>
              .
            </p>
          ) : (
            <p className="text-sm text-destructive">
              The saved configuration is no longer valid, so the bot skips this
              rule. Edit it and save to fix it.
            </p>
          )}

          {config && botSendHint(target) ? (
            <p className="flex items-start gap-1.5 text-xs text-warning-foreground">
              <TriangleAlert
                aria-hidden="true"
                className="mt-0.5 size-3.5 shrink-0 text-warning"
              />
              {botSendHint(target)}
            </p>
          ) : null}

          <div className="text-sm">
            <span className="text-muted-foreground">Last result: </span>
            {last ? (
              <span className="inline-flex flex-wrap items-center gap-x-2 gap-y-1">
                <ExecutionStatusBadge status={last.status} />
                <span className="text-muted-foreground">
                  for {formatLongDate(last.windowStart)} (UTC), fired{" "}
                  {formatRelativeTime(last.createdAt, now)}
                </span>
              </span>
            ) : (
              <span className="text-muted-foreground">
                It has not fired yet.
              </span>
            )}
            {note ? (
              <p className="mt-1 text-xs text-muted-foreground">{note}</p>
            ) : null}
          </div>

          <RuleControls
            ruleId={rule.id}
            ruleName={rule.name}
            enabled={rule.enabled}
          />
        </CardContent>
      </Card>
    </li>
  );
}

export function RuleList({
  rules,
  channels,
  now,
}: {
  rules: readonly RuleView[];
  channels: readonly ChannelOption[];
  now: Date;
}) {
  if (rules.length === 0) {
    return (
      <EmptyState
        icon={Workflow}
        title="No rules yet"
        description="Create a rule to have the bot post a message when your server reaches an activity level."
      />
    );
  }
  return (
    <ul className="space-y-3">
      {rules.map((rule) => (
        <RuleRow key={rule.id} rule={rule} channels={channels} now={now} />
      ))}
    </ul>
  );
}
