import Link from "next/link";
import { BotStatusPanel } from "@/features/communities/components/bot-status";
import { AutoRefresh } from "@/features/communities/components/auto-refresh";
import { CommunityHeader } from "@/features/communities/components/community-header";
import { StatCard } from "@/components/common/stat-card";
import { Card, CardContent } from "@/components/ui/card";
import { formatDateTimeUtc, formatNumber } from "@/lib/format";
import { moderationHref } from "@/lib/moderation-params";
import type { OverviewBot } from "@/server/activity/context";
import type { UserCommunity } from "@/server/communities";
import type { ModerationOverview } from "@/server/moderation";
import { CaseFiltersForm } from "./case-filters";
import { CaseList } from "./case-list";
import { isInFlight } from "./case-status";
import { CreateCaseForm } from "./create-case-form";
import { ModerationTabs } from "./moderation-tabs";

/** Poll quickly while the bot is working on a request. */
const BUSY_REFRESH_MS = 5_000;

/** /moderation for an OWNER, ADMIN or MODERATOR of a community with the bot installed. */
export function ModerationView({
  community,
  bot,
  data,
  now,
}: {
  community: UserCommunity;
  bot: OverviewBot;
  data: ModerationOverview;
  now: Date;
}) {
  const { stats, filters } = data;
  const busy = data.cases.some(isInFlight);
  return (
    <div className="mx-auto w-full max-w-5xl space-y-6">
      <CommunityHeader community={community} botStatus={bot.status} />
      {bot.status === "offline" ? (
        <BotStatusPanel
          status="offline"
          connectedAt={bot.connectedAt}
          lastSeenAt={bot.lastSeenAt}
          now={now}
        />
      ) : null}
      <ModerationTabs current="cases" />

      <section aria-labelledby="mod-overview-heading" className="space-y-3">
        <h3
          id="mod-overview-heading"
          className="text-lg font-semibold tracking-tight"
        >
          Overview
        </h3>
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <StatCard
            label="Cases"
            value={formatNumber(stats.totalCases)}
            hint="All requests in this community."
          />
          <StatCard
            label="Warnings, last 7 days"
            value={formatNumber(stats.warningsLast7Days)}
            hint="Warnings the bot recorded."
          />
          <StatCard
            label="Active timeouts"
            value={formatNumber(stats.activeTimeouts.length)}
            hint="Confirmed and not yet over or removed."
          />
          <StatCard
            label="In progress"
            value={formatNumber(stats.inProgress)}
            hint="Waiting for the bot or being applied."
          />
        </div>
        <p role="status" className="text-sm text-muted-foreground">
          {stats.needsAttention > 0 ? (
            <>
              <strong className="font-medium text-foreground">
                {formatNumber(stats.needsAttention)}
              </strong>{" "}
              {stats.needsAttention === 1 ? "case needs" : "cases need"}{" "}
              attention (unconfirmed, or failed in the last 7 days).{" "}
              <Link
                className="underline underline-offset-4"
                href={moderationHref(filters, { status: "UNCERTAIN", page: 1 })}
              >
                Show unconfirmed
              </Link>
              {" · "}
              <Link
                className="underline underline-offset-4"
                href={moderationHref(filters, { status: "FAILED", page: 1 })}
              >
                Show failed
              </Link>
            </>
          ) : (
            "Nothing needs attention."
          )}
        </p>
        {stats.activeTimeouts.length > 0 ? (
          <Card>
            <CardContent>
              <h4 className="mb-2 text-sm font-medium">
                Members timed out now
              </h4>
              <ul className="divide-y text-sm">
                {stats.activeTimeouts.map((t) => (
                  <li
                    key={t.caseId}
                    className="flex flex-wrap justify-between gap-2 py-1.5"
                  >
                    <Link
                      href={`/moderation/cases/${t.caseId}`}
                      className="underline-offset-4 hover:underline"
                    >
                      {t.targetUsername ?? t.targetDiscordId}
                    </Link>
                    <span className="text-muted-foreground">
                      until {formatDateTimeUtc(t.until)} UTC
                    </span>
                  </li>
                ))}
              </ul>
            </CardContent>
          </Card>
        ) : null}
      </section>

      {data.canManage ? (
        <CreateCaseForm
          communityName={community.name}
          botOffline={bot.status === "offline"}
        />
      ) : (
        <p
          role="status"
          className="rounded-lg border px-4 py-3 text-sm text-muted-foreground"
        >
          You can view cases. Only owners and administrators can create actions
          or resolve cases.
        </p>
      )}

      <section aria-labelledby="mod-cases-heading" className="space-y-3">
        <h3
          id="mod-cases-heading"
          className="text-lg font-semibold tracking-tight"
        >
          Cases
        </h3>
        <CaseFiltersForm filters={filters} />
        <CaseList
          cases={data.cases}
          filters={filters}
          total={data.total}
          hasNextPage={data.hasNextPage}
        />
      </section>

      <AutoRefresh intervalMs={busy ? BUSY_REFRESH_MS : undefined} />
    </div>
  );
}
