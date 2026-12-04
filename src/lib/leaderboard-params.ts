import { z } from "zod";
import { LEADERBOARD_PERIODS, type LeaderboardPeriod } from "./engagement";

/** Deepest page the leaderboard serves (25 per page = 2 500 members). */
export const MAX_LEADERBOARD_PAGE = 100;

const periodSchema = z.enum(LEADERBOARD_PERIODS).catch("lifetime");
const pageSchema = z
  .string()
  .regex(/^[1-9]\d{0,2}$/)
  .transform(Number)
  .pipe(z.number().max(MAX_LEADERBOARD_PAGE))
  .catch(1);

/** `?period=&page=` (strings, arrays or absent) -> safe values; anything invalid is the default. */
export function parseLeaderboardParams(raw: {
  period?: unknown;
  page?: unknown;
}): {
  period: LeaderboardPeriod;
  page: number;
} {
  return {
    period: periodSchema.parse(raw.period),
    page: pageSchema.parse(raw.page),
  };
}
