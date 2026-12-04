import type { PrismaClient } from "@/generated/prisma/client";
import { engagementSettingsSchema } from "@/lib/engagement";
import { startOfUtcDay } from "@/lib/utc-day";
import { silentLogger, type Logger } from "./logger";
import { computeXpAwards, xpDayKey, type XpSettings } from "./xp";

/** A NEXUS community as the bot sees it. */
export interface CommunityRef {
  id: string;
  discordGuildId: string;
  botConnectedAt: Date | null;
}

/**
 * What is persisted for one message in `message_events`: the fields below
 * except `authorUsername`. No content, no embeds, no attachments, no mentions
 * (data minimization). `authorUsername` only feeds the XP member snapshot; it
 * is never written to `message_events` and never logged.
 */
export interface MessageEventRecord {
  communityId: string;
  discordMessageId: string;
  discordGuildId: string;
  discordChannelId: string;
  authorDiscordId: string;
  authorUsername: string;
  occurredAt: Date;
}

/** The narrow persistence interface the bot services depend on. */
export interface BotRepository {
  /** Communities that exist in NEXUS for these guild IDs (never creates). */
  findCommunitiesByGuildIds(
    guildIds: readonly string[],
  ): Promise<CommunityRef[]>;
  /**
   * Idempotent insert; resolves to the number of rows actually stored. Awards
   * XP for the newly stored rows in the same transaction (all or nothing).
   */
  insertMessageEvents(records: readonly MessageEventRecord[]): Promise<number>;
  /** Set `botConnectedAt = at` only where it is still null. */
  markConnected(communityIds: readonly string[], at: Date): Promise<number>;
  /** Clear `botConnectedAt` (bot removed). `botLastSeenAt` is left alone. */
  markDisconnected(communityIds: readonly string[]): Promise<number>;
  /** Set `botLastSeenAt = at`. */
  touch(communityIds: readonly string[], at: Date): Promise<number>;
}

type Db = Pick<PrismaClient, "community" | "$transaction">;

export function createPrismaBotRepository(
  db: Db,
  logger: Logger = silentLogger,
): BotRepository {
  return {
    async findCommunitiesByGuildIds(guildIds) {
      if (guildIds.length === 0) return [];
      return db.community.findMany({
        where: { discordGuildId: { in: [...guildIds] } },
        select: { id: true, discordGuildId: true, botConnectedAt: true },
      });
    },

    async insertMessageEvents(records) {
      if (records.length === 0) return 0;
      return db.$transaction(
        async (tx) => {
          const usernames = new Map(
            records.map((r) => [r.discordMessageId, r.authorUsername]),
          );
          // Explicit mapping: `authorUsername` must never reach message_events.
          // Only rows inserted here come back, so duplicates never earn XP.
          const inserted = await tx.messageEvent.createManyAndReturn({
            data: records.map((r) => ({
              communityId: r.communityId,
              discordMessageId: r.discordMessageId,
              discordGuildId: r.discordGuildId,
              discordChannelId: r.discordChannelId,
              authorDiscordId: r.authorDiscordId,
              occurredAt: r.occurredAt,
            })),
            skipDuplicates: true,
            select: {
              communityId: true,
              discordMessageId: true,
              authorDiscordId: true,
              occurredAt: true,
            },
          });
          if (inserted.length === 0) return 0;

          const communityIds = [...new Set(inserted.map((e) => e.communityId))];
          const settingsRows = await tx.communityEngagementSettings.findMany({
            where: { communityId: { in: communityIds }, enabled: true },
          });
          // Sorted lock order so concurrent batches cannot deadlock.
          for (const row of settingsRows.sort((a, b) =>
            a.communityId < b.communityId ? -1 : 1,
          )) {
            const parsed = engagementSettingsSchema.safeParse(row);
            // No enabledAt means no safe cutoff: never award retroactively.
            if (!parsed.success || !row.enabledAt) {
              logger.warn("xp_settings_invalid", {
                communityId: row.communityId,
              });
              continue;
            }
            const settings: XpSettings = {
              ...parsed.data,
              enabledAt: row.enabledAt,
            };
            const communityId = row.communityId;
            const events = inserted
              .filter((e) => e.communityId === communityId)
              .map((e) => ({
                discordMessageId: e.discordMessageId,
                authorDiscordId: e.authorDiscordId,
                authorUsername: usernames.get(e.discordMessageId) ?? "",
                occurredAt: e.occurredAt,
              }));

            await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('nexus:xp:' || ${communityId}))`;

            // Read state only after the lock: a concurrent batch may have moved it.
            const authors = [...new Set(events.map((e) => e.authorDiscordId))];
            const days = [
              ...new Set(
                events.map((e) => startOfUtcDay(e.occurredAt).getTime()),
              ),
            ].map((t) => new Date(t));
            const [members, dayRows] = await Promise.all([
              tx.communityMemberExperience.findMany({
                where: { communityId, authorDiscordId: { in: authors } },
                select: { authorDiscordId: true, lastAwardedAt: true },
              }),
              tx.communityMemberDailyExperience.findMany({
                where: {
                  communityId,
                  authorDiscordId: { in: authors },
                  day: { in: days },
                },
                select: { authorDiscordId: true, day: true, xp: true },
              }),
            ]);

            const awards = computeXpAwards(
              events,
              settings,
              new Map(members.map((m) => [m.authorDiscordId, m.lastAwardedAt])),
              new Map(
                dayRows.map((d) => [xpDayKey(d.authorDiscordId, d.day), d.xp]),
              ),
            );
            for (const a of awards) {
              await tx.communityMemberExperience.upsert({
                where: {
                  communityId_authorDiscordId: {
                    communityId,
                    authorDiscordId: a.authorDiscordId,
                  },
                },
                create: {
                  communityId,
                  authorDiscordId: a.authorDiscordId,
                  username: a.username,
                  totalXp: a.xp,
                  lastAwardedAt: a.lastAwardedAt,
                },
                update: {
                  username: a.username,
                  totalXp: { increment: a.xp },
                  lastAwardedAt: a.lastAwardedAt,
                },
              });
              for (const d of a.days) {
                await tx.communityMemberDailyExperience.upsert({
                  where: {
                    communityId_authorDiscordId_day: {
                      communityId,
                      authorDiscordId: a.authorDiscordId,
                      day: d.day,
                    },
                  },
                  create: {
                    communityId,
                    authorDiscordId: a.authorDiscordId,
                    day: d.day,
                    xp: d.xp,
                    awards: d.awards,
                  },
                  update: {
                    xp: { increment: d.xp },
                    awards: { increment: d.awards },
                  },
                });
              }
            }
          }
          return inserted.length;
        },
        { timeout: 15_000 },
      );
    },

    async markConnected(communityIds, at) {
      if (communityIds.length === 0) return 0;
      const result = await db.community.updateMany({
        where: { id: { in: [...communityIds] }, botConnectedAt: null },
        data: { botConnectedAt: at },
      });
      return result.count;
    },

    async markDisconnected(communityIds) {
      if (communityIds.length === 0) return 0;
      const result = await db.community.updateMany({
        where: { id: { in: [...communityIds] }, botConnectedAt: { not: null } },
        data: { botConnectedAt: null },
      });
      return result.count;
    },

    async touch(communityIds, at) {
      if (communityIds.length === 0) return 0;
      const result = await db.community.updateMany({
        where: { id: { in: [...communityIds] } },
        data: { botLastSeenAt: at },
      });
      return result.count;
    },
  };
}
