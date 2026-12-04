import type { EngagementSettings } from "@/lib/engagement";
import { startOfUtcDay, utcDayKey } from "@/lib/utc-day";

/**
 * XP awarding (Phase 6). Pure: no I/O, so the rules are unit-tested without a
 * database. The repository loads the current state, calls this, and writes the
 * result in the same transaction that inserted the events.
 */

/** A message event that THIS transaction inserted (duplicates never get here). */
export interface XpEvent {
  discordMessageId: string;
  authorDiscordId: string;
  authorUsername: string;
  occurredAt: Date;
}

/** Validated settings of an enabled community. */
export type XpSettings = Pick<
  EngagementSettings,
  "xpPerMessage" | "cooldownSeconds" | "dailyXpCap"
> & { enabledAt: Date };

export interface MemberAward {
  authorDiscordId: string;
  /** Username of the latest awarded event in the batch. */
  username: string;
  xp: number;
  /** `occurredAt` of the latest awarded event (drives the next cooldown). */
  lastAwardedAt: Date;
  /** XP and award count to add per UTC day (`day` is 00:00Z). */
  days: Array<{ day: Date; xp: number; awards: number }>;
}

/** Key of the `dayXp` map: the author's XP on one UTC day. */
export const xpDayKey = (authorDiscordId: string, day: Date) =>
  `${authorDiscordId}:${utcDayKey(day)}`;

// Snowflakes: longer means bigger; same length compares lexicographically.
const compareIds = (a: string, b: string) =>
  a.length - b.length || (a < b ? -1 : a > b ? 1 : 0);

/**
 * Apply the awarding rules to the events of one community.
 *
 * @param lastAwardedAt each member's current `lastAwardedAt` (absent = never)
 * @param dayXp XP already earned per (author, UTC day), see `xpDayKey`
 */
export function computeXpAwards(
  events: readonly XpEvent[],
  settings: XpSettings,
  lastAwardedAt: ReadonlyMap<string, Date | null>,
  dayXp: ReadonlyMap<string, number>,
): MemberAward[] {
  const cooldownMs = settings.cooldownSeconds * 1000;
  const sorted = events
    .filter((e) => e.occurredAt >= settings.enabledAt)
    .sort(
      (a, b) =>
        a.occurredAt.getTime() - b.occurredAt.getTime() ||
        compareIds(a.discordMessageId, b.discordMessageId),
    );

  const awards = new Map<string, MemberAward>();
  const dayTotals = new Map<string, number>(dayXp);
  for (const event of sorted) {
    const author = event.authorDiscordId;
    const previous =
      awards.get(author)?.lastAwardedAt ?? lastAwardedAt.get(author) ?? null;
    // An event older than the last award fails this too (negative difference).
    if (
      previous &&
      event.occurredAt.getTime() - previous.getTime() < cooldownMs
    ) {
      continue;
    }

    const day = startOfUtcDay(event.occurredAt);
    const key = xpDayKey(author, day);
    const earned = dayTotals.get(key) ?? 0;
    const xp = Math.min(settings.xpPerMessage, settings.dailyXpCap - earned);
    if (xp <= 0) continue;
    dayTotals.set(key, earned + xp);

    const award = awards.get(author) ?? {
      authorDiscordId: author,
      username: event.authorUsername,
      xp: 0,
      lastAwardedAt: event.occurredAt,
      days: [],
    };
    award.xp += xp;
    award.username = event.authorUsername;
    award.lastAwardedAt = event.occurredAt;
    const dayRow = award.days.find((d) => d.day.getTime() === day.getTime());
    if (dayRow) {
      dayRow.xp += xp;
      dayRow.awards += 1;
    } else {
      award.days.push({ day, xp, awards: 1 });
    }
    awards.set(author, award);
  }
  return [...awards.values()];
}
