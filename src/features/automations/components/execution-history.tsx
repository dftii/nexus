import { History } from "lucide-react";
import { EmptyState } from "@/components/common/empty-state";
import { Card, CardContent } from "@/components/ui/card";
import { MAX_SEND_ATTEMPTS } from "@/lib/automations";
import { formatDateTimeUtc, formatLongDate, formatNumber } from "@/lib/format";
import { startOfUtcDay } from "@/lib/utc-day";
import type { ChannelOption, ExecutionView } from "@/server/automations";
import { channelLabel } from "../channels";
import { ExecutionResolve } from "./execution-resolve";
import { ExecutionStatusBadge, executionNote } from "./execution-status";

function ExecutionRow({
  execution: e,
  channels,
  now,
}: {
  execution: ExecutionView;
  channels: readonly ChannelOption[];
  now: Date;
}) {
  const note = executionNote(e);
  const sameDay = e.windowStart.getTime() === startOfUtcDay(now).getTime();
  return (
    <li className="space-y-1.5 py-3 first:pt-0 last:pb-0">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <span className="font-medium">{e.ruleName}</span>
        <ExecutionStatusBadge status={e.status} />
        <span className="text-sm text-muted-foreground">
          {formatLongDate(e.windowStart)} (UTC)
        </span>
      </div>
      <p className="text-xs text-muted-foreground">
        {formatNumber(e.triggerCount)} messages recorded when it fired · target{" "}
        {channelLabel(channels, e.channelId)} · created{" "}
        {formatDateTimeUtc(e.createdAt)}
        {e.messageId ? ` · Discord message ${e.messageId}` : ""}
      </p>
      {note ? <p className="text-sm">{note}</p> : null}
      {e.status === "UNCERTAIN" && !e.resolvedAt ? (
        <ExecutionResolve
          executionId={e.id}
          canRetry={sameDay && e.attempts < MAX_SEND_ATTEMPTS}
        />
      ) : null}
    </li>
  );
}

export function ExecutionHistory({
  executions,
  channels,
  now,
}: {
  executions: readonly ExecutionView[];
  channels: readonly ChannelOption[];
  now: Date;
}) {
  if (executions.length === 0) {
    return (
      <EmptyState
        icon={History}
        title="Nothing has run yet"
        description="Each time a rule fires, it is listed here with its result."
      />
    );
  }
  return (
    <Card>
      <CardContent>
        <ul className="divide-y">
          {executions.map((e) => (
            <ExecutionRow
              key={e.id}
              execution={e}
              channels={channels}
              now={now}
            />
          ))}
        </ul>
      </CardContent>
    </Card>
  );
}
