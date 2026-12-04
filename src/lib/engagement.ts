import { z } from "zod";

/**
 * XP and levels (Phase 6), shared by the web app (validates on write, shows
 * levels) and the bot (re-validates settings on read). Pure: no I/O, safe in
 * client components.
 */

export const XP_PER_MESSAGE = { min: 1, max: 100, default: 10 } as const;
export const COOLDOWN_SECONDS = { min: 10, max: 3600, default: 60 } as const;
export const DAILY_XP_CAP = { min: 100, max: 5000, default: 500 } as const;

const bounded = (range: { min: number; max: number }) =>
  z.coerce
    .number({ error: "Enter a number" })
    .int({ error: "Use a whole number" })
    .min(range.min, { error: `At least ${range.min}` })
    .max(range.max, { error: `At most ${range.max}` });

export const engagementSettingsSchema = z.object({
  enabled: z.boolean(),
  xpPerMessage: bounded(XP_PER_MESSAGE),
  cooldownSeconds: bounded(COOLDOWN_SECONDS),
  dailyXpCap: bounded(DAILY_XP_CAP),
});

export type EngagementSettings = z.infer<typeof engagementSettingsSchema>;

/** What a community without a settings row gets: XP off. */
export const DEFAULT_ENGAGEMENT_SETTINGS: EngagementSettings = {
  enabled: false,
  xpPerMessage: XP_PER_MESSAGE.default,
  cooldownSeconds: COOLDOWN_SECONDS.default,
  dailyXpCap: DAILY_XP_CAP.default,
};

/** Total XP needed to reach `level` (level 1 needs 0): 100 × (level − 1)². */
export function xpForLevel(level: number): number {
  const n = Math.max(1, Math.floor(level));
  return 100 * (n - 1) ** 2;
}

export interface LevelProgress {
  level: number;
  totalXp: number;
  /** Total XP at which the current level started. */
  currentLevelXp: number;
  /** Total XP at which the next level starts. */
  nextLevelXp: number;
  /** XP earned since the current level started. */
  xpIntoLevel: number;
  /** XP still needed for the next level. */
  xpRemaining: number;
  /** 0 to 100, rounded down to one decimal. */
  progressPercent: number;
}

/**
 * Level for a total XP. Total XP is authoritative; the level is always
 * derived. Invalid input (negative, NaN, Infinity) counts as 0 XP. The float
 * square root is corrected by integer checks, so thresholds are exact even
 * for very large totals.
 */
export function levelForXp(totalXp: number): LevelProgress {
  const xp =
    Number.isFinite(totalXp) && totalXp > 0
      ? Math.min(Math.floor(totalXp), Number.MAX_SAFE_INTEGER)
      : 0;
  let level = Math.floor(Math.sqrt(xp / 100)) + 1;
  while (level > 1 && xpForLevel(level) > xp) level -= 1;
  while (xpForLevel(level + 1) <= xp) level += 1;

  const currentLevelXp = xpForLevel(level);
  const nextLevelXp = xpForLevel(level + 1);
  const span = nextLevelXp - currentLevelXp;
  const xpIntoLevel = xp - currentLevelXp;
  return {
    level,
    totalXp: xp,
    currentLevelXp,
    nextLevelXp,
    xpIntoLevel,
    xpRemaining: nextLevelXp - xp,
    progressPercent: Math.floor((xpIntoLevel / span) * 1000) / 10,
  };
}

/** Leaderboard windows. Period windows include today (UTC). */
export const LEADERBOARD_PERIODS = ["lifetime", "7d", "30d"] as const;
export type LeaderboardPeriod = (typeof LEADERBOARD_PERIODS)[number];
export const PERIOD_DAYS: Record<
  Exclude<LeaderboardPeriod, "lifetime">,
  number
> = { "7d": 7, "30d": 30 };
export const LEADERBOARD_PAGE_SIZE = 25;
