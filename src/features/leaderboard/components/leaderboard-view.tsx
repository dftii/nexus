import Link from "next/link";
import { Trophy, TriangleAlert } from "lucide-react";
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
import { BotInstallPanel } from "@/features/communities/components/bot-install-panel";
import { BotStatusPanel } from "@/features/communities/components/bot-status";
import { CommunityHeader } from "@/features/communities/components/community-header";
import { LEADERBOARD_PERIODS, type LeaderboardPeriod } from "@/lib/engagement";
import { formatDateTimeUtc } from "@/lib/format";
import type { ActivityResult } from "@/server/activity/context";
import type { EngagementOverview } from "@/server/engagement";
import { LeaderboardTable } from "./leaderboard-table";
import { SettingsForm } from "./settings-form";

const PERIOD_TAB: Record<LeaderboardPeriod, string> = {
  lifetime: "All time",
  "7d": "Last 7 days",
  "30d": "Last 30 days",
};

const href = (period: LeaderboardPeriod, page: number) =>
  `/leaderboard?period=${period}&page=${page}`;

function PeriodTabs({ period }: { period: LeaderboardPeriod }) {
  return (
    <nav aria-label="Leaderboard period" className="flex flex-wrap gap-2">
      {LEADERBOARD_PERIODS.map((p) => (
        <Button
          key={p}
          asChild
          size="sm"
          variant={p === period ? "default" : "outline"}
        >
          <Link
            href={href(p, 1)}
            aria-current={p === period ? "page" : undefined}
          >
            {PERIOD_TAB[p]}
          </Link>
        </Button>
      ))}
    </nav>
  );
}

function Pagination({ data }: { data: EngagementOverview }) {
  if (data.page === 1 && !data.hasNextPage) return null;
  return (
    <nav
      aria-label="Pagination"
      className="mt-4 flex items-center justify-between gap-2"
    >
      {data.page > 1 ? (
        <Button asChild variant="outline" size="sm">
          <Link href={href(data.period, data.page - 1)}>Previous page</Link>
        </Button>
      ) : (
        <span />
      )}
      <span className="text-sm text-muted-foreground">Page {data.page}</span>
      {data.hasNextPage ? (
        <Button asChild variant="outline" size="sm">
          <Link href={href(data.period, data.page + 1)}>Next page</Link>
        </Button>
      ) : (
        <span />
      )}
    </nav>
  );
}

function HowXpWorks({ data }: { data: EngagementOverview }) {
  const { settings } = data;
  return (
    <Card role="region" aria-labelledby="xp-how-heading">
      <CardHeader>
        <CardTitle id="xp-how-heading">How XP works</CardTitle>
        <CardDescription>
          {settings.enabled
            ? `Each recorded message earns ${settings.xpPerMessage} XP, at most once every ${settings.cooldownSeconds} seconds per member and ${settings.dailyXpCap} XP per UTC day.`
            : "XP is off for this community."}
          {settings.enabled && data.enabledAt
            ? ` XP has counted since ${formatDateTimeUtc(data.enabledAt)} UTC.`
            : ""}
        </CardDescription>
      </CardHeader>
      <CardContent>
        <ul className="list-disc space-y-1 pl-5 text-sm text-muted-foreground">
          <li>
            Only messages the bot records while XP is on count. Nothing is
            awarded retroactively, and NEXUS never reads message text.
          </li>
          <li>
            Levels come from total XP. Rankings for 7 and 30 days include today
            and use UTC days.
          </li>
          <li>Role rewards for levels are not available yet.</li>
        </ul>
      </CardContent>
    </Card>
  );
}

/** /leaderboard for any member of a community whose bot is installed (or not). */
export function LeaderboardView({
  data,
  inviteUrl,
  now,
}: {
  data: Extract<ActivityResult<EngagementOverview>, { status: "ok" }>;
  inviteUrl: string | null;
  now: Date;
}) {
  const { community, bot, activity } = data;
  const header = (
    <CommunityHeader community={community} botStatus={bot.status} />
  );
  if (!activity) {
    return (
      <div className="mx-auto w-full max-w-4xl space-y-6">
        {header}
        <BotInstallPanel
          communityName={community.name}
          discordGuildId={community.discordGuildId}
          inviteUrl={inviteUrl}
        />
      </div>
    );
  }

  const { settings, rows } = activity;
  return (
    <div className="mx-auto w-full max-w-5xl space-y-6">
      {header}
      {bot.status === "offline" ? (
        <BotStatusPanel
          status="offline"
          connectedAt={bot.connectedAt}
          lastSeenAt={bot.lastSeenAt}
          now={now}
        />
      ) : null}
      {!settings.enabled ? (
        <p
          role="status"
          className="flex items-start gap-2 rounded-lg border px-4 py-3 text-sm"
        >
          <TriangleAlert
            aria-hidden="true"
            className="mt-0.5 size-4 shrink-0 text-warning"
          />
          <span>
            XP is turned off, so nobody is earning it right now.{" "}
            {activity.canManage
              ? "Turn it on in the XP settings below."
              : "Ask an owner or administrator to turn it on."}
          </span>
        </p>
      ) : null}

      <HowXpWorks data={activity} />

      <section aria-labelledby="ranking-heading" className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h3
            id="ranking-heading"
            className="text-lg font-semibold tracking-tight"
          >
            Leaderboard
          </h3>
          <PeriodTabs period={activity.period} />
        </div>
        {rows.length === 0 ? (
          settings.enabled || activity.page > 1 ? (
            <EmptyState
              icon={Trophy}
              title={
                activity.page > 1
                  ? "No members on this page"
                  : "Nobody has earned XP yet"
              }
              description={
                activity.page > 1
                  ? "This page is past the end of the ranking."
                  : "XP appears here after members send messages the bot records while XP is on."
              }
              action={
                activity.page > 1 ? (
                  <Button asChild variant="outline">
                    <Link href={href(activity.period, 1)}>Back to page 1</Link>
                  </Button>
                ) : undefined
              }
            />
          ) : null
        ) : (
          <Card>
            <CardContent>
              <LeaderboardTable rows={rows} period={activity.period} />
              <Pagination data={activity} />
            </CardContent>
          </Card>
        )}
      </section>

      {activity.canManage ? <SettingsForm initial={settings} /> : null}
      <AutoRefresh />
    </div>
  );
}
