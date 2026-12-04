import { describe, expect, it } from "vitest";
import {
  MAX_LEADERBOARD_PAGE,
  parseLeaderboardParams,
} from "@/lib/leaderboard-params";

describe("parseLeaderboardParams", () => {
  it("defaults to lifetime, page 1", () => {
    expect(parseLeaderboardParams({})).toEqual({ period: "lifetime", page: 1 });
  });

  it("accepts the three periods and pages in range", () => {
    for (const period of ["lifetime", "7d", "30d"] as const) {
      expect(parseLeaderboardParams({ period, page: "3" })).toEqual({
        period,
        page: 3,
      });
    }
    expect(
      parseLeaderboardParams({ page: String(MAX_LEADERBOARD_PAGE) }).page,
    ).toBe(MAX_LEADERBOARD_PAGE);
  });

  it.each([
    ["90d", "0"],
    ["", "-1"],
    ["7D", "1.5"],
    [["7d", "30d"], ["2"]],
    [undefined, "abc"],
    [null, "1e2"],
    [7, 2],
    ["constructor", String(MAX_LEADERBOARD_PAGE + 1)],
    ["7d ", "0003"],
    ["bad", "99999999999"],
  ])("falls back to the defaults for period=%j page=%j", (period, page) => {
    const parsed = parseLeaderboardParams({ period, page });
    expect(parsed.page).toBe(1);
    expect(parsed.period).toBe("lifetime");
  });
});
