import "server-only";

import { engagementSettingsSchema } from "@/lib/engagement";
import { getActiveCommunity } from "@/server/communities";
import { getDb } from "@/server/db";
import { canManageEngagement } from "./access";
import type { EngagementErrorCode, EngagementResult } from "./types";

const fail = (
  code: EngagementErrorCode,
  fieldErrors?: Record<string, string>,
): EngagementResult => ({
  status: "error",
  code,
  ...(fieldErrors ? { fieldErrors } : {}),
});

/**
 * Save the XP settings of the session's active community (never a caller-given
 * id). OWNER or ADMIN only; `input` is untrusted and validated again here.
 * `enabledAt` becomes `now` when XP goes from off to on and is kept on a
 * re-save while it is already on, so no message from before the switch-on ever
 * earns XP.
 */
export async function saveEngagementSettings(
  userId: string,
  input: unknown,
  now = new Date(),
): Promise<EngagementResult> {
  try {
    const community = await getActiveCommunity(userId);
    if (!community) return fail("no_community");
    if (!canManageEngagement(community.role)) return fail("forbidden");

    const parsed = engagementSettingsSchema.safeParse(input);
    if (!parsed.success) {
      const errors: Record<string, string> = {};
      for (const issue of parsed.error.issues) {
        errors[issue.path.join(".")] ??= issue.message;
      }
      return fail("invalid", errors);
    }

    const db = getDb();
    const previous = await db.communityEngagementSettings.findUnique({
      where: { communityId: community.id },
      select: { enabled: true, enabledAt: true },
    });
    // shortcut: read-then-write; two simultaneous saves can only move enabledAt
    // later (less XP, never more). Upgrade to a locked transaction if it matters.
    const enabledAt = parsed.data.enabled
      ? previous?.enabled && previous.enabledAt
        ? previous.enabledAt
        : now
      : (previous?.enabledAt ?? null);
    await db.communityEngagementSettings.upsert({
      where: { communityId: community.id },
      create: { communityId: community.id, ...parsed.data, enabledAt },
      update: { ...parsed.data, enabledAt },
    });
    return { status: "ok" };
  } catch {
    return fail("db_error");
  }
}
