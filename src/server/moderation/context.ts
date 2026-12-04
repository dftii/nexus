import "server-only";

import type { CaseFilters } from "@/lib/moderation-params";
import { loadActivity } from "@/server/activity/context";
import { canManageModeration, canViewModeration } from "./access";
import { loadCaseDetail, loadOverview } from "./queries";

/**
 * Page loaders. The community comes only from `getActiveCommunity` (through
 * `loadActivity`); for roles that may not view moderation nothing is read.
 * `activity` is null while the bot is not installed or the role is not enough:
 * the page checks `community.role` / `bot.status` to tell which.
 */
export function getModerationPage(
  userId: string,
  filters: CaseFilters,
  now = new Date(),
) {
  return loadActivity(userId, now, async ({ community }) =>
    canViewModeration(community.role)
      ? loadOverview(
          community.id,
          filters,
          canManageModeration(community.role),
          now,
        )
      : null,
  );
}

export function getCaseDetailPage(
  userId: string,
  caseId: string,
  now = new Date(),
) {
  return loadActivity(userId, now, async ({ community }) =>
    canViewModeration(community.role)
      ? loadCaseDetail(
          community.id,
          caseId,
          canManageModeration(community.role),
        )
      : null,
  );
}
