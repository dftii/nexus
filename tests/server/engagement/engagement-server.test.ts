import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getActiveCommunity: vi.fn(),
  findUnique: vi.fn(),
  upsert: vi.fn(),
  findMany: vi.fn(),
  groupBy: vi.fn(),
  auditCreate: vi.fn(),
}));
vi.mock("@/server/communities", () => ({
  getActiveCommunity: mocks.getActiveCommunity,
}));
vi.mock("@/server/db", () => {
  const db = {
    communityEngagementSettings: {
      findUnique: mocks.findUnique,
      upsert: mocks.upsert,
    },
    communityMemberExperience: { findMany: mocks.findMany },
    communityMemberDailyExperience: { groupBy: mocks.groupBy },
    user: {
      findUniqueOrThrow: async () => ({
        discordId: "900000000000000001",
        username: "ana",
        displayName: "Ana",
      }),
    },
    auditEvent: { create: mocks.auditCreate },
    $transaction: async (fn: (tx: unknown) => unknown) => fn(db),
  };
  return { getDb: () => db };
});

import { DEFAULT_ENGAGEMENT_SETTINGS } from "@/lib/engagement";
import { canManageEngagement } from "@/server/engagement/access";
import { saveEngagementSettings } from "@/server/engagement/mutations";
import { loadLeaderboard } from "@/server/engagement/queries";

const NOW = new Date("2026-12-04T12:00:00.000Z");
const VALID = {
  enabled: true,
  xpPerMessage: "10",
  cooldownSeconds: "60",
  dailyXpCap: "500",
};

beforeEach(() => {
  for (const m of Object.values(mocks)) m.mockReset();
  mocks.getActiveCommunity.mockResolvedValue({ id: "com_1", role: "OWNER" });
  mocks.findUnique.mockResolvedValue(null);
  mocks.findMany.mockResolvedValue([]);
  mocks.groupBy.mockResolvedValue([]);
});

describe("canManageEngagement", () => {
  it("allows only OWNER and ADMIN", () => {
    expect(canManageEngagement("OWNER")).toBe(true);
    expect(canManageEngagement("ADMIN")).toBe(true);
    expect(canManageEngagement("MODERATOR")).toBe(false);
    expect(canManageEngagement("MEMBER")).toBe(false);
  });
});

describe("loadLeaderboard", () => {
  it("returns disabled defaults when the community has no settings row", async () => {
    const out = await loadLeaderboard("com_1", "lifetime", 1, NOW);
    expect(out.settings).toEqual(DEFAULT_ENGAGEMENT_SETTINGS);
    expect(out.settings.enabled).toBe(false);
    expect(out.enabledAt).toBeNull();
    expect(out.rows).toEqual([]);
  });

  it("asks for one extra row to know there is a next page, and ranks from the page offset", async () => {
    mocks.findMany.mockResolvedValue(
      Array.from({ length: 26 }, (_, i) => ({
        authorDiscordId: `d${i}`,
        username: `u${i}`,
        totalXp: 1000 - i,
      })),
    );
    const out = await loadLeaderboard("com_1", "lifetime", 3, NOW);
    expect(mocks.findMany).toHaveBeenCalledOnce();
    expect(mocks.findMany.mock.calls[0]![0]).toMatchObject({
      where: { communityId: "com_1" },
      skip: 50,
      take: 26,
    });
    expect(out.rows).toHaveLength(25);
    expect(out.rows[0]!.rank).toBe(51);
    expect(out.hasNextPage).toBe(true);
  });

  it("windows the 7-day ranking to today and the 6 previous UTC days", async () => {
    await loadLeaderboard("com_1", "7d", 1, NOW);
    expect(mocks.groupBy.mock.calls[0]![0].where.day.gte).toEqual(
      new Date("2026-11-28T00:00:00.000Z"),
    );
    await loadLeaderboard("com_1", "30d", 1, NOW);
    expect(mocks.groupBy.mock.calls[1]![0].where.day.gte).toEqual(
      new Date("2026-11-05T00:00:00.000Z"),
    );
    // Empty window: no second query for member details.
    expect(mocks.findMany).not.toHaveBeenCalled();
  });
});

describe("saveEngagementSettings", () => {
  it.each(["MODERATOR", "MEMBER"])(
    "rejects a %s without touching the database",
    async (role) => {
      mocks.getActiveCommunity.mockResolvedValue({ id: "com_1", role });
      expect(await saveEngagementSettings("u1", VALID, NOW)).toEqual({
        status: "error",
        code: "forbidden",
      });
      expect(mocks.upsert).not.toHaveBeenCalled();
      expect(mocks.auditCreate).not.toHaveBeenCalled();
    },
  );

  it("answers no_community when the user has none", async () => {
    mocks.getActiveCommunity.mockResolvedValue(null);
    expect(await saveEngagementSettings("u1", VALID, NOW)).toMatchObject({
      code: "no_community",
    });
  });

  it("rejects out-of-range values with per-field messages", async () => {
    const result = await saveEngagementSettings(
      "u1",
      {
        enabled: true,
        xpPerMessage: "0",
        cooldownSeconds: "5",
        dailyXpCap: "99999",
      },
      NOW,
    );
    expect(result).toMatchObject({ status: "error", code: "invalid" });
    if (result.status === "error") {
      expect(Object.keys(result.fieldErrors ?? {}).sort()).toEqual([
        "cooldownSeconds",
        "dailyXpCap",
        "xpPerMessage",
      ]);
    }
    expect(mocks.upsert).not.toHaveBeenCalled();
    expect(mocks.auditCreate).not.toHaveBeenCalled();
  });

  it("writes to the session's community and sets enabledAt on first enable", async () => {
    expect(await saveEngagementSettings("u1", VALID, NOW)).toEqual({
      status: "ok",
    });
    expect(mocks.upsert.mock.calls[0]![0]).toMatchObject({
      where: { communityId: "com_1" },
      create: { communityId: "com_1", enabled: true, enabledAt: NOW },
    });
  });

  it("records one audit event with the new and previous values", async () => {
    mocks.findUnique.mockResolvedValue({
      enabled: false,
      enabledAt: null,
      xpPerMessage: 5,
      cooldownSeconds: 30,
      dailyXpCap: 200,
    });
    await saveEngagementSettings("u1", VALID, NOW);
    expect(mocks.auditCreate).toHaveBeenCalledOnce();
    expect(mocks.auditCreate.mock.calls[0]![0].data).toMatchObject({
      communityId: "com_1",
      actorType: "USER",
      actorUserId: "u1",
      actorDiscordId: "900000000000000001",
      actorName: "Ana",
      action: "xp.settings.updated",
      entityType: "community",
      entityId: "com_1",
      metadata: {
        enabled: true,
        xpPerMessage: 10,
        cooldownSeconds: 60,
        dailyXpCap: 500,
        previousEnabled: false,
        previousXpPerMessage: 5,
        previousCooldownSeconds: 30,
        previousDailyXpCap: 200,
      },
    });
  });

  it("does not audit a re-save that changes nothing", async () => {
    mocks.findUnique.mockResolvedValue({
      enabled: true,
      enabledAt: NOW,
      xpPerMessage: 10,
      cooldownSeconds: 60,
      dailyXpCap: 500,
    });
    expect(await saveEngagementSettings("u1", VALID, NOW)).toEqual({
      status: "ok",
    });
    expect(mocks.auditCreate).not.toHaveBeenCalled();
  });

  it("maps a database failure to db_error without details", async () => {
    mocks.upsert.mockRejectedValue(new Error("password=secret"));
    expect(await saveEngagementSettings("u1", VALID, NOW)).toEqual({
      status: "error",
      code: "db_error",
    });
  });
});
