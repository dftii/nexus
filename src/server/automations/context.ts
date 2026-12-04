import "server-only";

import { loadActivity } from "@/server/activity/context";
import { canManageAutomations } from "./access";
import { loadOverview, loadRuleForm } from "./queries";

/**
 * Page loaders. The community comes only from `getActiveCommunity` (through
 * `loadActivity`); for roles that may not manage automations nothing is read.
 * `activity` is null while the bot is not installed or the role is not enough:
 * the page checks `community.role` / `bot.status` to tell which.
 */
export function getAutomationsPage(userId: string, now = new Date()) {
  return loadActivity(userId, now, async ({ community }) =>
    canManageAutomations(community.role) ? loadOverview(community.id) : null,
  );
}

/** `ruleId` null = the create form. */
export function getRuleFormPage(
  userId: string,
  ruleId: string | null,
  now = new Date(),
) {
  return loadActivity(userId, now, async ({ community }) =>
    canManageAutomations(community.role)
      ? loadRuleForm(community.id, ruleId)
      : null,
  );
}
