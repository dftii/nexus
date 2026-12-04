import { describe, expect, it } from "vitest";
import {
  DEFAULT_ENGAGEMENT_SETTINGS,
  engagementSettingsSchema,
  levelForXp,
  xpForLevel,
} from "@/lib/engagement";

describe("xpForLevel", () => {
  it("follows 100 × (N − 1)²", () => {
    expect([1, 2, 3, 4, 5, 10].map(xpForLevel)).toEqual([
      0, 100, 400, 900, 1600, 8100,
    ]);
  });
});

describe("levelForXp", () => {
  it("is exact at and around every threshold up to level 200", () => {
    for (let level = 2; level <= 200; level++) {
      const threshold = xpForLevel(level);
      expect(levelForXp(threshold - 1).level).toBe(level - 1);
      expect(levelForXp(threshold).level).toBe(level);
      expect(levelForXp(threshold + 1).level).toBe(level);
    }
  });

  it("computes progress within the level", () => {
    expect(levelForXp(250)).toEqual({
      level: 2,
      totalXp: 250,
      currentLevelXp: 100,
      nextLevelXp: 400,
      xpIntoLevel: 150,
      xpRemaining: 150,
      progressPercent: 50,
    });
    expect(levelForXp(0).progressPercent).toBe(0);
    expect(levelForXp(399).progressPercent).toBe(99.6);
  });

  it("treats invalid input as 0 XP", () => {
    for (const bad of [-1, Number.NaN, Number.NEGATIVE_INFINITY]) {
      expect(levelForXp(bad)).toMatchObject({ level: 1, totalXp: 0 });
    }
  });

  it("stays exact for very large totals", () => {
    for (const xp of [2_147_483_647, 1e15, Number.MAX_SAFE_INTEGER]) {
      const p = levelForXp(xp);
      expect(xpForLevel(p.level)).toBeLessThanOrEqual(p.totalXp);
      expect(xpForLevel(p.level + 1)).toBeGreaterThan(p.totalXp);
      expect(p.progressPercent).toBeGreaterThanOrEqual(0);
      expect(p.progressPercent).toBeLessThan(100);
    }
    expect(levelForXp(Number.POSITIVE_INFINITY).totalXp).toBe(0);
  });
});

describe("engagementSettingsSchema", () => {
  it("defaults to disabled 10 / 60 / 500", () => {
    expect(DEFAULT_ENGAGEMENT_SETTINGS).toEqual({
      enabled: false,
      xpPerMessage: 10,
      cooldownSeconds: 60,
      dailyXpCap: 500,
    });
    expect(
      engagementSettingsSchema.safeParse(DEFAULT_ENGAGEMENT_SETTINGS).success,
    ).toBe(true);
  });

  it("accepts the range edges and coerces form strings", () => {
    const parsed = engagementSettingsSchema.parse({
      enabled: true,
      xpPerMessage: "100",
      cooldownSeconds: "10",
      dailyXpCap: "5000",
    });
    expect(parsed).toEqual({
      enabled: true,
      xpPerMessage: 100,
      cooldownSeconds: 10,
      dailyXpCap: 5000,
    });
  });

  it.each([
    ["xpPerMessage", 0],
    ["xpPerMessage", 101],
    ["xpPerMessage", 1.5],
    ["cooldownSeconds", 9],
    ["cooldownSeconds", 3601],
    ["dailyXpCap", 99],
    ["dailyXpCap", 5001],
    ["dailyXpCap", "abc"],
  ])("rejects %s = %s", (field, value) => {
    const result = engagementSettingsSchema.safeParse({
      ...DEFAULT_ENGAGEMENT_SETTINGS,
      [field]: value,
    });
    expect(result.success).toBe(false);
  });
});
