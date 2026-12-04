import "server-only";

import type { LeaderboardPeriod } from "@/lib/engagement";
import { loadActivity } from "@/server/activity/context";
import { canManageEngagement } from "./access";
import { loadLeaderboard } from "./queries";

/**
 * Page loader. The community comes only from `getActiveCommunity` (through
 * `loadActivity`); `activity` is null while the bot is not installed.
 */
export function getLeaderboardPage(
  userId: string,
  period: LeaderboardPeriod,
  page: number,
  now = new Date(),
) {
  return loadActivity(userId, now, async ({ community }) => ({
    ...(await loadLeaderboard(community.id, period, page, now)),
    canManage: canManageEngagement(community.role),
  }));
}
