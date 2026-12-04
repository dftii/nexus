import "server-only";

import { engagementSettingsSchema } from "@/lib/engagement";
import { getActiveCommunity } from "@/server/communities";
import { recordAudit, userActor } from "@/server/audit";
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

    // The settings write and its audit event commit together or not at all.
    await getDb().$transaction(async (tx) => {
      const previous = await tx.communityEngagementSettings.findUnique({
        where: { communityId: community.id },
        select: {
          enabled: true,
          enabledAt: true,
          xpPerMessage: true,
          cooldownSeconds: true,
          dailyXpCap: true,
        },
      });
      // shortcut: read-then-write; two simultaneous saves can only move enabledAt
      // later (less XP, never more). Upgrade to a locked transaction if it matters.
      const enabledAt = parsed.data.enabled
        ? previous?.enabled && previous.enabledAt
          ? previous.enabledAt
          : now
        : (previous?.enabledAt ?? null);
      await tx.communityEngagementSettings.upsert({
        where: { communityId: community.id },
        create: { communityId: community.id, ...parsed.data, enabledAt },
        update: { ...parsed.data, enabledAt },
      });
      const unchanged =
        previous !== null &&
        previous.enabled === parsed.data.enabled &&
        previous.xpPerMessage === parsed.data.xpPerMessage &&
        previous.cooldownSeconds === parsed.data.cooldownSeconds &&
        previous.dailyXpCap === parsed.data.dailyXpCap;
      if (unchanged) return;
      await recordAudit(
        {
          communityId: community.id,
          actor: await userActor(userId, tx),
          action: "xp.settings.updated",
          entityType: "community",
          entityId: community.id,
          metadata: {
            enabled: parsed.data.enabled,
            xpPerMessage: parsed.data.xpPerMessage,
            cooldownSeconds: parsed.data.cooldownSeconds,
            dailyXpCap: parsed.data.dailyXpCap,
            previousEnabled: previous?.enabled ?? null,
            previousXpPerMessage: previous?.xpPerMessage ?? null,
            previousCooldownSeconds: previous?.cooldownSeconds ?? null,
            previousDailyXpCap: previous?.dailyXpCap ?? null,
          },
        },
        tx,
      );
    });
    return { status: "ok" };
  } catch {
    return fail("db_error");
  }
}
