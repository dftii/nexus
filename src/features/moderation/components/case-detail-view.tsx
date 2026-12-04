import Link from "next/link";
import { ArrowLeft, FileQuestion } from "lucide-react";
import { EmptyState } from "@/components/common/empty-state";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { AutoRefresh } from "@/features/communities/components/auto-refresh";
import { BotStatusPanel } from "@/features/communities/components/bot-status";
import { CommunityHeader } from "@/features/communities/components/community-header";
import { auditActionLabel } from "@/lib/audit";
import { formatDateTimeUtc } from "@/lib/format";
import { MODERATION_ACTION_LABELS, formatDuration } from "@/lib/moderation";
import type { OverviewBot } from "@/server/activity/context";
import type { UserCommunity } from "@/server/communities";
import type { AuditEventView, CaseDetail } from "@/server/moderation";
import { CaseRow } from "./case-list";
import {
  CaseStatusBadge,
  caseNote,
  isInFlight,
  memberLabel,
} from "./case-status";
import { CorrectionForm } from "./correction-form";
import { ModerationTabs } from "./moderation-tabs";
import { ResolveCase } from "./resolve-case";

function eventDetail(e: AuditEventView): string | null {
  const parts: string[] = [];
  if (e.note) parts.push(`Note: ${e.note}`);
  if (e.choice)
    parts.push(
      e.choice === "applied" ? "Marked as applied." : "Marked as not applied.",
    );
  if (e.applied !== null)
    parts.push(
      e.applied ? "Found applied in Discord." : "Not found in Discord.",
    );
  if (e.outcome) parts.push(`Outcome: ${e.outcome.replaceAll("_", " ")}.`);
  return parts.length > 0 ? parts.join(" ") : null;
}

function Field({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}) {
  return (
    <>
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="break-words">{children}</dd>
    </>
  );
}

/** /moderation/cases/[id] for an OWNER, ADMIN or MODERATOR of a community with the bot installed. */
export function CaseDetailView({
  community,
  bot,
  data,
  now,
}: {
  community: UserCommunity;
  bot: OverviewBot;
  data: CaseDetail;
  now: Date;
}) {
  const c = data.case;
  const header = (
    <CommunityHeader community={community} botStatus={bot.status} />
  );
  const back = (
    <Button asChild variant="outline" size="sm" className="self-start">
      <Link href="/moderation">
        <ArrowLeft aria-hidden="true" />
        All cases
      </Link>
    </Button>
  );
  if (!c) {
    return (
      <div className="mx-auto w-full max-w-4xl space-y-6">
        {header}
        <EmptyState
          icon={FileQuestion}
          title="Case not found"
          description="It does not exist in this community. It may have been opened from another server's link."
          action={back}
        />
      </div>
    );
  }

  const note = caseNote(c);
  const unresolved = c.status === "UNCERTAIN" && !c.resolvedAt;
  return (
    <div className="mx-auto w-full max-w-4xl space-y-6">
      {header}
      {bot.status === "offline" ? (
        <BotStatusPanel
          status="offline"
          connectedAt={bot.connectedAt}
          lastSeenAt={bot.lastSeenAt}
          now={now}
        />
      ) : null}
      <div className="flex flex-wrap items-center justify-between gap-3">
        {back}
        <ModerationTabs current="cases" />
      </div>

      <Card role="region" aria-labelledby="case-heading">
        <CardHeader>
          <CardTitle
            id="case-heading"
            className="flex flex-wrap items-center gap-3"
          >
            {MODERATION_ACTION_LABELS[c.actionType]}
            <CaseStatusBadge status={c.status} />
          </CardTitle>
          <CardDescription>Case {c.id}</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-[10rem_1fr]">
            <Field label="Member">{memberLabel(c)}</Field>
            <Field label="Reason">{c.reason}</Field>
            {c.durationSeconds ? (
              <Field label="Duration">
                {formatDuration(c.durationSeconds)}
              </Field>
            ) : null}
            {c.timeoutUntil ? (
              <Field label="Timeout until">
                {formatDateTimeUtc(c.timeoutUntil)} UTC
              </Field>
            ) : null}
            <Field label="Requested by">
              {c.moderatorName} ({c.moderatorDiscordId})
            </Field>
            <Field label="Requested at">
              {formatDateTimeUtc(c.createdAt)} UTC
            </Field>
            {c.completedAt ? (
              <Field label="Finished at">
                {formatDateTimeUtc(c.completedAt)} UTC
              </Field>
            ) : null}
            <Field label="Attempts">{c.attempts}</Field>
            {c.verifiedAt ? (
              <Field label="Last checked in Discord">
                {formatDateTimeUtc(c.verifiedAt)} UTC
              </Field>
            ) : null}
            {c.resolvedAt ? (
              <Field label="Resolved at">
                {formatDateTimeUtc(c.resolvedAt)} UTC
              </Field>
            ) : null}
          </dl>
          {note ? <p className="text-sm">{note}</p> : null}
          {unresolved && data.canManage ? <ResolveCase caseId={c.id} /> : null}
          {unresolved && !data.canManage ? (
            <p className="text-sm text-muted-foreground">
              An owner or administrator needs to check this in Discord and
              record the result.
            </p>
          ) : null}
        </CardContent>
      </Card>

      <section aria-labelledby="case-events-heading" className="space-y-3">
        <h3
          id="case-events-heading"
          className="text-lg font-semibold tracking-tight"
        >
          Audit trail of this case
        </h3>
        <Card>
          <CardContent className="space-y-4">
            {data.events.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                No events recorded.
              </p>
            ) : (
              <ol className="divide-y">
                {data.events.map((e) => {
                  const detail = eventDetail(e);
                  return (
                    <li
                      key={e.id}
                      className="space-y-0.5 py-2 first:pt-0 last:pb-0"
                    >
                      <p className="text-sm font-medium">
                        {auditActionLabel(e.action)}
                      </p>
                      <p className="text-xs text-muted-foreground">
                        {e.actorType === "BOT"
                          ? "NEXUS bot"
                          : (e.actorName ?? "A moderator")}{" "}
                        · {formatDateTimeUtc(e.createdAt)} UTC
                      </p>
                      {detail ? (
                        <p className="text-sm break-words">{detail}</p>
                      ) : null}
                    </li>
                  );
                })}
              </ol>
            )}
            {data.canManage ? (
              <CorrectionForm key={data.events.length} caseId={c.id} />
            ) : null}
          </CardContent>
        </Card>
      </section>

      <section aria-labelledby="case-history-heading" className="space-y-3">
        <h3
          id="case-history-heading"
          className="text-lg font-semibold tracking-tight"
        >
          Other cases for this member
        </h3>
        {data.previous.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            No other cases for this member.
          </p>
        ) : (
          <Card>
            <CardContent>
              <ul className="divide-y">
                {data.previous.map((p) => (
                  <CaseRow key={p.id} c={p} />
                ))}
              </ul>
            </CardContent>
          </Card>
        )}
      </section>

      <AutoRefresh intervalMs={isInFlight(c) ? 5_000 : undefined} />
    </div>
  );
}
