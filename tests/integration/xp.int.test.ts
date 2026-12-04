import { afterAll, beforeEach, describe, expect, it } from "vitest";
import type { PrismaClient } from "@/generated/prisma/client";
import {
  createPrismaBotRepository,
  type MessageEventRecord,
} from "@/bot/services/repository";
import {
  createTestPrisma,
  hasTestDatabase,
  resetTestDatabase,
} from "../helpers/test-db";
import { createCommunity } from "./aggregation-helpers";

const ENABLED_AT = new Date("2026-12-01T00:00:00.000Z");
const DAY = "2026-12-02";

let counter = 0;
const nextMessageId = () => `8${String(++counter).padStart(17, "0")}`;

/** A record `seconds` after 10:00:00Z of `DAY`. */
function rec(
  communityId: string,
  seconds: number,
  extra: Partial<MessageEventRecord> = {},
): MessageEventRecord {
  return {
    communityId,
    discordMessageId: nextMessageId(),
    discordGuildId: "g",
    discordChannelId: "ch1",
    authorDiscordId: "u1",
    authorUsername: "alice",
    occurredAt: new Date(Date.parse(`${DAY}T10:00:00.000Z`) + seconds * 1000),
    ...extra,
  };
}

describe.skipIf(!hasTestDatabase)("XP awarding (PostgreSQL)", () => {
  let db: PrismaClient;
  let repo: ReturnType<typeof createPrismaBotRepository>;

  beforeEach(async () => {
    db ??= createTestPrisma();
    repo ??= createPrismaBotRepository(db);
    await resetTestDatabase(db);
  });
  afterAll(async () => {
    await db?.$disconnect();
  });

  async function enabledCommunity(
    settings: Partial<{
      xpPerMessage: number;
      cooldownSeconds: number;
      dailyXpCap: number;
      enabledAt: Date;
    }> = {},
  ) {
    const c = await createCommunity(db);
    await db.communityEngagementSettings.create({
      data: {
        communityId: c.id,
        enabled: true,
        enabledAt: ENABLED_AT,
        ...settings,
      },
    });
    return c.id;
  }

  const members = (communityId: string) =>
    db.communityMemberExperience.findMany({
      where: { communityId },
      orderBy: { authorDiscordId: "asc" },
    });
  const days = (communityId: string) =>
    db.communityMemberDailyExperience.findMany({
      where: { communityId },
      orderBy: [{ authorDiscordId: "asc" }, { day: "asc" }],
    });

  it("awards XP, daily totals and the username snapshot", async () => {
    const c = await enabledCommunity();
    const stored = await repo.insertMessageEvents([
      rec(c, 0),
      rec(c, 30), // inside the 60 s cooldown
      rec(c, 60),
      rec(c, 0, { authorDiscordId: "u2", authorUsername: "bob" }),
    ]);
    expect(stored).toBe(4);

    const m = await members(c);
    expect(m.map((x) => [x.authorDiscordId, x.username, x.totalXp])).toEqual([
      ["u1", "alice", 20],
      ["u2", "bob", 10],
    ]);
    expect(m[0]!.lastAwardedAt).toEqual(new Date(`${DAY}T10:01:00.000Z`));
    const d = await days(c);
    expect(d.map((x) => [x.authorDiscordId, x.xp, x.awards])).toEqual([
      ["u1", 20, 2],
      ["u2", 10, 1],
    ]);
    expect(d[0]!.day).toEqual(new Date(`${DAY}T00:00:00.000Z`));
  });

  it("enforces the daily cap across batches and resets it at UTC midnight", async () => {
    const c = await enabledCommunity({
      xpPerMessage: 60,
      dailyXpCap: 100,
      cooldownSeconds: 10,
    });
    await repo.insertMessageEvents([rec(c, 0), rec(c, 20)]);
    await repo.insertMessageEvents([rec(c, 40)]); // cap already reached
    const next = new Date("2026-12-03T00:00:00.000Z");
    await repo.insertMessageEvents([rec(c, 0, { occurredAt: next })]);

    expect((await members(c))[0]!.totalXp).toBe(160); // 60 + 40, then 60
    expect((await days(c)).map((x) => [x.xp, x.awards])).toEqual([
      [100, 2],
      [60, 1],
    ]);
  });

  it("awards a duplicate batch only once", async () => {
    const c = await enabledCommunity();
    const batch = [rec(c, 0), rec(c, 120), rec(c, 240)];
    expect(await repo.insertMessageEvents(batch)).toBe(3);
    expect(await repo.insertMessageEvents(batch)).toBe(0);
    expect((await members(c))[0]!.totalXp).toBe(30);
    expect((await days(c))[0]!.awards).toBe(3);
  });

  it("stays consistent when the same batch is ingested concurrently", async () => {
    const c = await enabledCommunity({ cooldownSeconds: 10 });
    const batch = [rec(c, 0), rec(c, 20), rec(c, 40)];
    const stored = await Promise.all([
      repo.insertMessageEvents(batch),
      repo.insertMessageEvents(batch),
      repo.insertMessageEvents(batch),
    ]);
    expect(stored.reduce((a, b) => a + b, 0)).toBe(3);
    expect((await members(c))[0]!.totalXp).toBe(30);
    expect((await days(c))[0]).toMatchObject({ xp: 30, awards: 3 });
  });

  it("stays consistent with overlapping and distinct concurrent batches", async () => {
    const c = await enabledCommunity({ cooldownSeconds: 10 });
    const m = Array.from({ length: 6 }, (_, i) => rec(c, i * 20));
    const other = (s: number) =>
      rec(c, s, { authorDiscordId: "u2", authorUsername: "bob" });
    const [a, b] = await Promise.all([
      repo.insertMessageEvents([m[0]!, m[1]!, m[2]!, m[3]!, other(0)]),
      repo.insertMessageEvents([m[2]!, m[3]!, m[4]!, m[5]!, other(20)]),
    ]);
    // Every distinct message stored exactly once.
    expect(a + b).toBe(8);
    expect(await db.messageEvent.count({ where: { communityId: c } })).toBe(8);

    // Which messages arrive "late" depends on commit order, but the totals
    // must always agree with each other and never double-award.
    for (const id of ["u1", "u2"]) {
      const member = (await members(c)).find((x) => x.authorDiscordId === id)!;
      const day = (await days(c)).find((x) => x.authorDiscordId === id)!;
      expect(member.totalXp).toBe(day.xp);
      expect(day.xp).toBe(day.awards * 10);
    }
    const u1 = (await members(c)).find((x) => x.authorDiscordId === "u1")!;
    expect(u1.totalXp).toBeGreaterThanOrEqual(30);
    expect(u1.totalXp).toBeLessThanOrEqual(60);
  });

  it("rolls back events and XP together, then awards once on retry", async () => {
    const c = await enabledCommunity();
    await db.$executeRawUnsafe(`
      CREATE FUNCTION xp_test_fail() RETURNS trigger AS $$
      BEGIN RAISE EXCEPTION 'forced xp failure'; END;
      $$ LANGUAGE plpgsql`);
    await db.$executeRawUnsafe(`
      CREATE TRIGGER xp_test_fail BEFORE INSERT ON community_member_daily_experience
      FOR EACH ROW EXECUTE FUNCTION xp_test_fail()`);
    const batch = [rec(c, 0), rec(c, 120)];
    try {
      await expect(repo.insertMessageEvents(batch)).rejects.toThrow();
    } finally {
      await db.$executeRawUnsafe(
        `DROP TRIGGER xp_test_fail ON community_member_daily_experience`,
      );
      await db.$executeRawUnsafe(`DROP FUNCTION xp_test_fail()`);
    }
    expect(await db.messageEvent.count()).toBe(0);
    expect(await members(c)).toEqual([]);
    expect(await days(c)).toEqual([]);

    // The batch writer retries the same records: new again, awarded once.
    expect(await repo.insertMessageEvents(batch)).toBe(2);
    expect((await members(c))[0]!.totalXp).toBe(20);
    expect((await days(c))[0]!.awards).toBe(2);
  });

  it("keeps XP when raw events are deleted by retention", async () => {
    const c = await enabledCommunity();
    await repo.insertMessageEvents([rec(c, 0), rec(c, 120)]);
    const sum = async () =>
      (
        await db.communityMemberDailyExperience.aggregate({
          where: { communityId: c },
          _sum: { xp: true },
        })
      )._sum.xp;
    expect(await sum()).toBe(20);

    await db.messageEvent.deleteMany({ where: { communityId: c } });

    expect(await db.messageEvent.count()).toBe(0);
    expect((await members(c))[0]!.totalXp).toBe(20);
    expect(await sum()).toBe(20);
    // Cooldown state survives too: a message right after the last award earns nothing.
    await repo.insertMessageEvents([rec(c, 130)]);
    expect((await members(c))[0]!.totalXp).toBe(20);
  });

  it("updates the username snapshot on a later award", async () => {
    const c = await enabledCommunity();
    await repo.insertMessageEvents([rec(c, 0)]);
    await repo.insertMessageEvents([rec(c, 300, { authorUsername: "alice2" })]);
    // In cooldown: no award, so the snapshot does not change.
    await repo.insertMessageEvents([rec(c, 310, { authorUsername: "alice3" })]);
    const [m] = await members(c);
    expect(m).toMatchObject({ username: "alice2", totalXp: 20 });
  });

  it("isolates communities and never writes the username to message_events", async () => {
    const a = await enabledCommunity({ xpPerMessage: 10 });
    const b = await enabledCommunity({ xpPerMessage: 25 });
    const off = await createCommunity(db); // no settings row
    await repo.insertMessageEvents([rec(a, 0), rec(b, 0), rec(off.id, 0)]);

    expect((await members(a))[0]!.totalXp).toBe(10);
    expect((await members(b))[0]!.totalXp).toBe(25);
    expect(await members(off.id)).toEqual([]);
    expect(await days(off.id)).toEqual([]);
    expect(
      await db.messageEvent.count({ where: { communityId: off.id } }),
    ).toBe(1);

    const cols = await db.$queryRaw<Array<{ column_name: string }>>`
      SELECT column_name FROM information_schema.columns
      WHERE table_name = 'message_events'`;
    expect(cols.map((x) => x.column_name)).not.toContain("username");
  });

  it("gives nothing to a disabled community", async () => {
    const c = await createCommunity(db);
    await db.communityEngagementSettings.create({
      data: { communityId: c.id, enabled: false, enabledAt: ENABLED_AT },
    });
    await repo.insertMessageEvents([rec(c.id, 0), rec(c.id, 120)]);
    expect(await db.messageEvent.count({ where: { communityId: c.id } })).toBe(
      2,
    );
    expect(await members(c.id)).toEqual([]);
    expect(await days(c.id)).toEqual([]);
  });

  it("gives nothing for events before enabledAt, even when delivered late", async () => {
    const c = await enabledCommunity({
      enabledAt: new Date(`${DAY}T10:00:00.000Z`),
    });
    await repo.insertMessageEvents([rec(c, -1), rec(c, -3600)]);
    expect(await members(c)).toEqual([]);
    await repo.insertMessageEvents([rec(c, 0)]); // exactly at enabledAt
    expect((await members(c))[0]!.totalXp).toBe(10);
  });
});
