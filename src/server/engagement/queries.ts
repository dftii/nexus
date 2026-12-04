import "server-only";

import {
  DEFAULT_ENGAGEMENT_SETTINGS,
  LEADERBOARD_PAGE_SIZE,
  PERIOD_DAYS,
  type LeaderboardPeriod,
} from "@/lib/engagement";
import { addUtcDays, startOfUtcDay } from "@/lib/utc-day";
import { getDb } from "@/server/db";
import type { EngagementOverview, LeaderboardRow } from "./types";

type Page = Pick<EngagementOverview, "rows" | "hasNextPage">;

/** Lifetime ranking: one indexed query (total XP desc, id asc). */
async function lifetimePage(communityId: string, skip: number): Promise<Page> {
  const found = await getDb().communityMemberExperience.findMany({
    where: { communityId },
    select: { authorDiscordId: true, username: true, totalXp: true },
    orderBy: [{ totalXp: "desc" }, { authorDiscordId: "asc" }],
    skip,
    take: LEADERBOARD_PAGE_SIZE + 1, // the extra row only says "there is a next page"
  });
  return {
    hasNextPage: found.length > LEADERBOARD_PAGE_SIZE,
    rows: found.slice(0, LEADERBOARD_PAGE_SIZE).map((m, i) => ({
      rank: skip + i + 1,
      discordId: m.authorDiscordId,
      username: m.username,
      totalXp: m.totalXp,
      periodXp: null,
    })),
  };
}

/**
 * 7/30-day ranking: today plus the previous days-1 UTC days, summed per
 * member in one grouped query, then one query for the names and lifetime XP of
 * exactly those members.
 */
async function periodPage(
  communityId: string,
  days: number,
  skip: number,
  now: Date,
): Promise<Page> {
  const db = getDb();
  const groups = await db.communityMemberDailyExperience.groupBy({
    by: ["authorDiscordId"],
    where: {
      communityId,
      day: { gte: addUtcDays(startOfUtcDay(now), -(days - 1)) },
    },
    _sum: { xp: true },
    orderBy: [{ _sum: { xp: "desc" } }, { authorDiscordId: "asc" }],
    skip,
    take: LEADERBOARD_PAGE_SIZE + 1,
  });
  const shown = groups.slice(0, LEADERBOARD_PAGE_SIZE);
  const members = shown.length
    ? await db.communityMemberExperience.findMany({
        where: {
          communityId,
          authorDiscordId: { in: shown.map((g) => g.authorDiscordId) },
        },
        select: { authorDiscordId: true, username: true, totalXp: true },
      })
    : [];
  const byId = new Map(members.map((m) => [m.authorDiscordId, m]));
  return {
    hasNextPage: groups.length > LEADERBOARD_PAGE_SIZE,
    rows: shown.map((g, i): LeaderboardRow => {
      const xp = g._sum.xp ?? 0;
      const member = byId.get(g.authorDiscordId);
      return {
        rank: skip + i + 1,
        discordId: g.authorDiscordId,
        // Should not happen (both tables are written together); stay readable.
        username: member?.username ?? g.authorDiscordId,
        totalXp: member?.totalXp ?? xp,
        periodXp: xp,
      };
    }),
  };
}

/** Settings (defaults when there is no row) and one ranking page of ONE community. */
export async function loadLeaderboard(
  communityId: string,
  period: LeaderboardPeriod,
  page: number,
  now: Date,
): Promise<Omit<EngagementOverview, "canManage">> {
  const skip = (page - 1) * LEADERBOARD_PAGE_SIZE;
  const [row, ranking] = await Promise.all([
    getDb().communityEngagementSettings.findUnique({
      where: { communityId },
      select: {
        enabled: true,
        xpPerMessage: true,
        cooldownSeconds: true,
        dailyXpCap: true,
        enabledAt: true,
      },
    }),
    period === "lifetime"
      ? lifetimePage(communityId, skip)
      : periodPage(communityId, PERIOD_DAYS[period], skip, now),
  ]);
  const { enabledAt, ...settings } = row ?? {
    ...DEFAULT_ENGAGEMENT_SETTINGS,
    enabledAt: null,
  };
  return { settings, enabledAt, period, page, ...ranking };
}
