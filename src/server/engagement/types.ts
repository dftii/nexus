import type { EngagementSettings, LeaderboardPeriod } from "@/lib/engagement";

export interface LeaderboardRow {
  /** 1-based position in the whole ranking, not in the page. */
  rank: number;
  discordId: string;
  username: string;
  /** Lifetime XP (the level is derived from it). */
  totalXp: number;
  /** XP inside the 7/30-day window; null for the lifetime ranking. */
  periodXp: number | null;
}

export interface EngagementOverview {
  settings: EngagementSettings;
  /** When XP was last switched on; null = never. */
  enabledAt: Date | null;
  period: LeaderboardPeriod;
  page: number;
  rows: LeaderboardRow[];
  hasNextPage: boolean;
  /** OWNER / ADMIN: may see and save the settings form. */
  canManage: boolean;
}

export type EngagementErrorCode =
  "no_community" | "forbidden" | "invalid" | "db_error";

export type EngagementResult =
  | { status: "ok" }
  | {
      status: "error";
      code: EngagementErrorCode;
      fieldErrors?: Record<string, string>;
    };
