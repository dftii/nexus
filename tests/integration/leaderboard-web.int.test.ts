import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import type { PrismaClient } from "@/generated/prisma/client";
import {
  createTestPrisma,
  hasTestDatabase,
  resetTestDatabase,
} from "../helpers/test-db";

// Point the web module at the disposable test database and a controllable viewer.
const holder = vi.hoisted(() => ({
  db: null as unknown,
  community: null as unknown,
}));
vi.mock("@/server/db", () => ({ getDb: () => holder.db }));
vi.mock("@/server/communities", () => ({
  getActiveCommunity: async () => holder.community,
}));

import { LEADERBOARD_PAGE_SIZE } from "@/lib/engagement";
import { saveEngagementSettings } from "@/server/engagement/mutations";
import { loadLeaderboard } from "@/server/engagement/queries";

const NOW = new Date("2026-12-04T12:00:00.000Z");
const day = (key: string) => new Date(`${key}T00:00:00.000Z`);

describe.skipIf(!hasTestDatabase)("leaderboard web side (PostgreSQL)", () => {
  let db: PrismaClient;
  let A = "";
  let B = "";

  function viewAs(communityId: string, role: string) {
    holder.community = {
      id: communityId,
      discordGuildId: "g",
      name: "x",
      iconUrl: null,
      role,
      botConnected: true,
    };
  }

  /** A member row plus daily XP rows ({ "2026-12-04": 30 }). */
  async function member(
    communityId: string,
    id: string,
    totalXp: number,
    days: Record<string, number> = {},
    username = `name_${id}`,
  ) {
    await db.communityMemberExperience.create({
      data: { communityId, authorDiscordId: id, username, totalXp },
    });
    for (const [d, xp] of Object.entries(days)) {
      await db.communityMemberDailyExperience.create({
        data: { communityId, authorDiscordId: id, day: day(d), xp, awards: 1 },
      });
    }
  }

  const ids = (rows: { discordId: string }[]) => rows.map((r) => r.discordId);

  beforeAll(() => {
    db = createTestPrisma();
    holder.db = db;
  });
  afterAll(async () => {
    await db.$disconnect();
  });

  beforeEach(async () => {
    await resetTestDatabase(db);
    const [a, b] = await Promise.all(
      ["A", "B"].map((name) =>
        db.community.create({
          data: { discordGuildId: `guild_${name}`, name },
        }),
      ),
    );
    A = a!.id;
    B = b!.id;
    // The acting user: the audit event snapshots their Discord identity.
    await db.user.create({
      data: { id: "u", discordId: "d_u", username: "u", displayName: "Una" },
    });
    viewAs(A, "OWNER");
  });

  describe("ranking", () => {
    it("is empty with default (disabled) settings when nothing exists", async () => {
      for (const period of ["lifetime", "7d", "30d"] as const) {
        const out = await loadLeaderboard(A, period, 1, NOW);
        expect(out.rows).toEqual([]);
        expect(out.hasNextPage).toBe(false);
        expect(out.settings.enabled).toBe(false);
        expect(out.enabledAt).toBeNull();
      }
    });

    it("lifetime: total XP desc, ties by authorDiscordId asc, ranks from 1", async () => {
      await member(A, "300", 500);
      await member(A, "100", 500);
      await member(A, "200", 900);
      await member(A, "400", 10);
      const out = await loadLeaderboard(A, "lifetime", 1, NOW);
      expect(ids(out.rows)).toEqual(["200", "100", "300", "400"]);
      expect(out.rows.map((r) => r.rank)).toEqual([1, 2, 3, 4]);
      expect(out.rows[0]).toMatchObject({
        username: "name_200",
        totalXp: 900,
        periodXp: null,
      });
    });

    it("7d includes today and the 6 previous UTC days, and excludes day 7", async () => {
      // NOW = 2026-12-04 -> window 2026-11-28 .. 2026-12-04
      await member(A, "edge_in", 50, { "2026-11-28": 20 });
      await member(A, "edge_out", 999, { "2026-11-27": 500 });
      await member(A, "today", 50, { "2026-12-04": 30 });
      await member(A, "mixed", 100, {
        "2026-12-04": 5,
        "2026-12-01": 10,
        "2026-11-27": 1000, // outside, must not count
      });
      const out = await loadLeaderboard(A, "7d", 1, NOW);
      expect(out.rows.map((r) => [r.discordId, r.periodXp])).toEqual([
        ["today", 30],
        ["edge_in", 20],
        ["mixed", 15],
      ]);
      // "mixed" 15 < edge_in 20 < today 30: order by period XP, not total XP.
      expect(out.rows[0]).toMatchObject({ rank: 1, totalXp: 50 });
    });

    it("30d window starts 29 days before today", async () => {
      await member(A, "in", 10, { "2026-11-05": 7 });
      await member(A, "out", 10, { "2026-11-04": 700 });
      const out = await loadLeaderboard(A, "30d", 1, NOW);
      expect(out.rows.map((r) => [r.discordId, r.periodXp])).toEqual([
        ["in", 7],
      ]);
    });

    it("the window moves with the clock (UTC midnight)", async () => {
      await member(A, "x", 10, { "2026-11-28": 7 });
      const before = new Date("2026-12-04T23:59:59.999Z");
      const after = new Date("2026-12-05T00:00:00.000Z");
      expect((await loadLeaderboard(A, "7d", 1, before)).rows).toHaveLength(1);
      expect((await loadLeaderboard(A, "7d", 1, after)).rows).toHaveLength(0);
    });

    it("period ties break by authorDiscordId asc", async () => {
      await member(A, "b", 1, { "2026-12-04": 10 });
      await member(A, "a", 1, { "2026-12-04": 10 });
      await member(A, "c", 1, { "2026-12-03": 10 });
      const out = await loadLeaderboard(A, "7d", 1, NOW);
      expect(ids(out.rows)).toEqual(["a", "b", "c"]);
    });

    it("paginates every ranking without gaps or overlaps", async () => {
      const total = LEADERBOARD_PAGE_SIZE * 2 + 5;
      for (let i = 0; i < total; i++) {
        const id = String(1000 + i); // later ids have less XP
        await member(A, id, 10_000 - i, { "2026-12-04": 1000 - i });
      }
      for (const period of ["lifetime", "7d"] as const) {
        const p1 = await loadLeaderboard(A, period, 1, NOW);
        const p2 = await loadLeaderboard(A, period, 2, NOW);
        const p3 = await loadLeaderboard(A, period, 3, NOW);
        const p4 = await loadLeaderboard(A, period, 4, NOW);
        expect(p1.rows).toHaveLength(LEADERBOARD_PAGE_SIZE);
        expect(p1.hasNextPage).toBe(true);
        expect(p2.hasNextPage).toBe(true);
        expect(p3.rows).toHaveLength(5);
        expect(p3.hasNextPage).toBe(false);
        expect(p4.rows).toEqual([]);
        const all = [...p1.rows, ...p2.rows, ...p3.rows];
        expect(all.map((r) => r.rank)).toEqual(
          Array.from({ length: total }, (_, i) => i + 1),
        );
        expect(ids(all)).toEqual(
          Array.from({ length: total }, (_, i) => String(1000 + i)),
        );
      }
    });

    it("exactly one full page has no next page", async () => {
      for (let i = 0; i < LEADERBOARD_PAGE_SIZE; i++) {
        await member(A, String(i).padStart(3, "0"), 100 - i);
      }
      const out = await loadLeaderboard(A, "lifetime", 1, NOW);
      expect(out.rows).toHaveLength(LEADERBOARD_PAGE_SIZE);
      expect(out.hasNextPage).toBe(false);
    });

    it("never mixes communities (lifetime and period)", async () => {
      await member(A, "mine", 10, { "2026-12-04": 10 });
      await member(B, "theirs", 9999, { "2026-12-04": 9999 });
      await member(
        B,
        "mine",
        5000,
        { "2026-12-04": 5000 },
        "same id, other community",
      );
      for (const period of ["lifetime", "7d", "30d"] as const) {
        const out = await loadLeaderboard(A, period, 1, NOW);
        expect(out.rows).toHaveLength(1);
        expect(out.rows[0]).toMatchObject({
          discordId: "mine",
          totalXp: 10,
          username: "name_mine",
        });
      }
    });

    it("reads each community's own settings", async () => {
      await db.communityEngagementSettings.create({
        data: {
          communityId: B,
          enabled: true,
          xpPerMessage: 99,
          cooldownSeconds: 11,
          dailyXpCap: 123,
          enabledAt: NOW,
        },
      });
      const a = await loadLeaderboard(A, "lifetime", 1, NOW);
      const b = await loadLeaderboard(B, "lifetime", 1, NOW);
      expect(a.settings.enabled).toBe(false);
      expect(b.settings).toEqual({
        enabled: true,
        xpPerMessage: 99,
        cooldownSeconds: 11,
        dailyXpCap: 123,
      });
      expect(b.enabledAt).toEqual(NOW);
    });
  });

  describe("saving settings", () => {
    const input = (over: Record<string, unknown> = {}) => ({
      enabled: true,
      xpPerMessage: "15",
      cooldownSeconds: "30",
      dailyXpCap: "300",
      ...over,
    });
    const stored = (communityId: string) =>
      db.communityEngagementSettings.findUnique({ where: { communityId } });

    it("creates the row and sets enabledAt when enabling for the first time", async () => {
      expect(await saveEngagementSettings("u", input(), NOW)).toEqual({
        status: "ok",
      });
      expect(await stored(A)).toMatchObject({
        enabled: true,
        xpPerMessage: 15,
        cooldownSeconds: 30,
        dailyXpCap: 300,
        enabledAt: NOW,
      });
    });

    const audits = (communityId: string) =>
      db.auditEvent.findMany({
        where: { communityId },
        orderBy: { createdAt: "asc" },
      });

    it("writes one audit event per real change, none for a no-op re-save", async () => {
      await saveEngagementSettings("u", input(), NOW);
      await saveEngagementSettings("u", input(), NOW); // identical: no event
      await saveEngagementSettings("u", input({ dailyXpCap: "400" }), NOW);
      const events = await audits(A);
      expect(events).toHaveLength(2);
      expect(events[0]).toMatchObject({
        actorType: "USER",
        actorUserId: "u",
        actorDiscordId: "d_u",
        actorName: "Una",
        action: "xp.settings.updated",
        entityType: "community",
        entityId: A,
        metadata: {
          enabled: true,
          xpPerMessage: 15,
          cooldownSeconds: 30,
          dailyXpCap: 300,
          previousEnabled: null,
          previousDailyXpCap: null,
        },
      });
      expect(events[1]!.metadata).toMatchObject({
        dailyXpCap: 400,
        previousDailyXpCap: 300,
      });
      expect(await audits(B)).toEqual([]);
    });

    it("writes no audit event when the save is rejected", async () => {
      viewAs(A, "MODERATOR");
      await saveEngagementSettings("u", input(), NOW);
      viewAs(A, "OWNER");
      await saveEngagementSettings("u", input({ xpPerMessage: "0" }), NOW);
      expect(await db.auditEvent.count()).toBe(0);
    });

    it("keeps enabledAt on a re-save while already enabled", async () => {
      await saveEngagementSettings("u", input(), NOW);
      const later = new Date(NOW.getTime() + 3_600_000);
      await saveEngagementSettings("u", input({ xpPerMessage: "20" }), later);
      expect(await stored(A)).toMatchObject({
        xpPerMessage: 20,
        enabledAt: NOW,
      });
    });

    it("keeps enabledAt while disabled and resets it on the next false -> true", async () => {
      await saveEngagementSettings("u", input(), NOW);
      const t1 = new Date(NOW.getTime() + 3_600_000);
      const t2 = new Date(NOW.getTime() + 7_200_000);
      await saveEngagementSettings("u", input({ enabled: false }), t1);
      expect(await stored(A)).toMatchObject({ enabled: false, enabledAt: NOW });
      await saveEngagementSettings("u", input(), t2);
      expect(await stored(A)).toMatchObject({ enabled: true, enabledAt: t2 });
    });

    it("saving disabled with no row stores enabledAt null", async () => {
      await saveEngagementSettings("u", input({ enabled: false }), NOW);
      expect(await stored(A)).toMatchObject({
        enabled: false,
        enabledAt: null,
      });
    });

    it("an ADMIN can save; the write lands in the session's community only", async () => {
      viewAs(B, "ADMIN");
      expect(await saveEngagementSettings("u", input(), NOW)).toEqual({
        status: "ok",
      });
      expect(await stored(B)).not.toBeNull();
      expect(await stored(A)).toBeNull();
    });

    it.each(["MODERATOR", "MEMBER"])(
      "rejects a %s and writes nothing",
      async (role) => {
        viewAs(A, role);
        expect(await saveEngagementSettings("u", input(), NOW)).toEqual({
          status: "error",
          code: "forbidden",
        });
        expect(await stored(A)).toBeNull();
      },
    );

    it("rejects no community", async () => {
      holder.community = null;
      expect(await saveEngagementSettings("u", input(), NOW)).toMatchObject({
        code: "no_community",
      });
    });

    it.each([
      ["xpPerMessage", "0"],
      ["xpPerMessage", "101"],
      ["xpPerMessage", "1.5"],
      ["xpPerMessage", "abc"],
      ["cooldownSeconds", "9"],
      ["cooldownSeconds", "3601"],
      ["dailyXpCap", "99"],
      ["dailyXpCap", "5001"],
    ])("rejects %s=%s without writing", async (field, value) => {
      const result = await saveEngagementSettings(
        "u",
        input({ [field]: value }),
        NOW,
      );
      expect(result).toMatchObject({ status: "error", code: "invalid" });
      if (result.status === "error") {
        expect(Object.keys(result.fieldErrors ?? {})).toEqual([field]);
      }
      expect(await stored(A)).toBeNull();
    });

    it("accepts the exact bounds", async () => {
      for (const v of [
        { xpPerMessage: "1", cooldownSeconds: "10", dailyXpCap: "100" },
        { xpPerMessage: "100", cooldownSeconds: "3600", dailyXpCap: "5000" },
      ]) {
        expect(await saveEngagementSettings("u", input(v), NOW)).toEqual({
          status: "ok",
        });
      }
    });

    it("a saved row is what the leaderboard loader returns", async () => {
      await saveEngagementSettings("u", input(), NOW);
      const out = await loadLeaderboard(A, "lifetime", 1, NOW);
      expect(out.settings).toEqual({
        enabled: true,
        xpPerMessage: 15,
        cooldownSeconds: 30,
        dailyXpCap: 300,
      });
      expect(out.enabledAt).toEqual(NOW);
    });
  });
});
