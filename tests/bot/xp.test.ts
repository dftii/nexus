import { describe, expect, it, vi } from "vitest";
import { createPrismaBotRepository } from "@/bot/services/repository";
import {
  computeXpAwards,
  xpDayKey,
  type XpEvent,
  type XpSettings,
} from "@/bot/services/xp";

const ENABLED_AT = new Date("2026-12-01T00:00:00.000Z");
const SETTINGS: XpSettings = {
  xpPerMessage: 10,
  cooldownSeconds: 60,
  dailyXpCap: 500,
  enabledAt: ENABLED_AT,
};

let n = 0;
function ev(at: string, extra: Partial<XpEvent> = {}): XpEvent {
  n += 1;
  return {
    discordMessageId: String(1000 + n),
    authorDiscordId: "u1",
    authorUsername: "alice",
    occurredAt: new Date(at),
    ...extra,
  };
}
const run = (
  events: XpEvent[],
  settings: Partial<XpSettings> = {},
  last: Array<[string, Date | null]> = [],
  dayXp: Array<[string, number]> = [],
) =>
  computeXpAwards(
    events,
    { ...SETTINGS, ...settings },
    new Map(last),
    new Map(dayXp),
  );

describe("computeXpAwards", () => {
  it("awards xpPerMessage and totals per member", () => {
    const [a] = run([
      ev("2026-12-02T10:00:00Z"),
      ev("2026-12-02T10:01:00Z"),
      ev("2026-12-02T10:02:00Z"),
    ]);
    expect(a).toMatchObject({ authorDiscordId: "u1", xp: 30 });
    expect(a!.lastAwardedAt).toEqual(new Date("2026-12-02T10:02:00Z"));
    expect(a!.days).toEqual([
      { day: new Date("2026-12-02T00:00:00Z"), xp: 30, awards: 3 },
    ]);
  });

  it("applies the cooldown, with the exact boundary awarding", () => {
    const [a] = run([
      ev("2026-12-02T10:00:00.000Z"),
      ev("2026-12-02T10:00:59.999Z"), // 1 ms short: nothing
      ev("2026-12-02T10:01:00.000Z"), // exactly 60 s after the first: awarded
      ev("2026-12-02T10:01:30.000Z"), // 30 s after the last award: nothing
    ]);
    expect(a!.xp).toBe(20);
    expect(a!.days[0]!.awards).toBe(2);
  });

  it("respects the persisted lastAwardedAt across batches", () => {
    const last: Array<[string, Date | null]> = [
      ["u1", new Date("2026-12-02T10:00:00Z")],
    ];
    expect(run([ev("2026-12-02T10:00:59Z")], {}, last)).toEqual([]);
    expect(run([ev("2026-12-02T10:01:00Z")], {}, last)[0]!.xp).toBe(10);
  });

  it("gives nothing to events older than lastAwardedAt (out of order)", () => {
    const last: Array<[string, Date | null]> = [
      ["u1", new Date("2026-12-02T10:30:00Z")],
    ];
    expect(run([ev("2026-12-02T09:00:00Z")], {}, last)).toEqual([]);
  });

  it("processes out-of-order input by occurredAt, then message id", () => {
    const late = ev("2026-12-02T10:05:00Z", { authorUsername: "late" });
    const early = ev("2026-12-02T10:00:00Z", { authorUsername: "early" });
    const [a] = run([late, early]);
    expect(a!.xp).toBe(20);
    expect(a!.username).toBe("late"); // latest awarded event wins
    expect(a!.lastAwardedAt).toEqual(late.occurredAt);

    // Same instant: the lower id is processed (and awarded) first.
    const b = ev("2026-12-02T11:00:00Z", {
      discordMessageId: "2000000000000002",
    });
    const a1 = ev("2026-12-02T11:00:00Z", {
      discordMessageId: "999999999999999",
    });
    const [c] = run([b, a1]);
    expect(c!.username).toBe("alice");
    expect(c!.xp).toBe(10); // the second one hits the cooldown (0 s apart)
  });

  it("clamps to the daily cap and never exceeds it", () => {
    const settings = { xpPerMessage: 40, dailyXpCap: 100, cooldownSeconds: 10 };
    const events = Array.from({ length: 6 }, (_, i) =>
      ev(`2026-12-02T10:0${i}:00Z`),
    );
    const [a] = run(events, settings);
    expect(a!.xp).toBe(100); // 40 + 40 + 20, then nothing
    expect(a!.days[0]).toMatchObject({ xp: 100, awards: 3 });
  });

  it("counts xp already earned that day and skips when the cap is reached", () => {
    const day = new Date("2026-12-02T00:00:00Z");
    const settings = { dailyXpCap: 100 };
    expect(
      run(
        [ev("2026-12-02T10:00:00Z")],
        settings,
        [],
        [[xpDayKey("u1", day), 95]],
      )[0]!.xp,
    ).toBe(5);
    expect(
      run(
        [ev("2026-12-02T10:00:00Z")],
        settings,
        [],
        [[xpDayKey("u1", day), 100]],
      ),
    ).toEqual([]);
    // A cap lowered below what was already earned also gives nothing.
    expect(
      run(
        [ev("2026-12-02T10:00:00Z")],
        settings,
        [],
        [[xpDayKey("u1", day), 140]],
      ),
    ).toEqual([]);
  });

  it("resets the cap at the UTC midnight boundary", () => {
    const settings = {
      dailyXpCap: 100,
      xpPerMessage: 100,
      cooldownSeconds: 10,
    };
    const [a] = run(
      [
        ev("2026-12-02T23:59:59.999Z"), // fills day 1
        ev("2026-12-03T00:00:00.000Z"), // first instant of day 2
        ev("2026-12-03T00:00:20.000Z"), // day 2 is full now
      ],
      settings,
    );
    expect(a!.xp).toBe(200);
    expect(a!.days).toEqual([
      { day: new Date("2026-12-02T00:00:00Z"), xp: 100, awards: 1 },
      { day: new Date("2026-12-03T00:00:00Z"), xp: 100, awards: 1 },
    ]);
  });

  it("ignores events before enabledAt (inclusive at the boundary)", () => {
    expect(run([ev("2026-11-30T23:59:59.999Z")])).toEqual([]);
    expect(run([ev("2026-12-01T00:00:00.000Z")])[0]!.xp).toBe(10);
  });

  it("keeps authors independent and refreshes each username", () => {
    const awards = run([
      ev("2026-12-02T10:00:00Z", {
        authorDiscordId: "u1",
        authorUsername: "a1",
      }),
      ev("2026-12-02T10:00:00Z", {
        authorDiscordId: "u2",
        authorUsername: "b1",
      }),
      ev("2026-12-02T10:05:00Z", {
        authorDiscordId: "u1",
        authorUsername: "a2",
      }),
    ]);
    const by = Object.fromEntries(awards.map((a) => [a.authorDiscordId, a]));
    expect(by.u1).toMatchObject({ xp: 20, username: "a2" });
    expect(by.u2).toMatchObject({ xp: 10, username: "b1" });
  });

  it("returns nothing for no events", () => {
    expect(run([])).toEqual([]);
  });
});

describe("insertMessageEvents: settings gate", () => {
  function setup(settingsRows: unknown[]) {
    const upsert = vi.fn();
    const tx = {
      messageEvent: {
        createManyAndReturn: vi.fn(async () => [
          {
            communityId: "c1",
            discordMessageId: "m1",
            authorDiscordId: "u1",
            occurredAt: new Date("2026-12-02T10:00:00Z"),
          },
        ]),
      },
      communityEngagementSettings: {
        findMany: vi.fn(async () => settingsRows),
      },
      communityMemberExperience: { findMany: vi.fn(async () => []), upsert },
      communityMemberDailyExperience: {
        findMany: vi.fn(async () => []),
        upsert,
      },
      $executeRaw: vi.fn(async () => 0),
    };
    const db = {
      community: {},
      $transaction: vi.fn(async (fn: (t: unknown) => unknown) => fn(tx)),
    };
    const logger = {
      debug: vi.fn(),
      info: vi.fn(),
      warn: vi.fn(),
      error: vi.fn(),
    };
    const repo = createPrismaBotRepository(db as never, logger);
    const record = {
      communityId: "c1",
      discordMessageId: "m1",
      discordGuildId: "g1",
      discordChannelId: "ch1",
      authorDiscordId: "u1",
      authorUsername: "alice",
      occurredAt: new Date("2026-12-02T10:00:00Z"),
    };
    return { repo, record, tx, upsert, logger };
  }
  const valid = {
    communityId: "c1",
    enabled: true,
    xpPerMessage: 10,
    cooldownSeconds: 60,
    dailyXpCap: 500,
    enabledAt: ENABLED_AT,
  };

  it("awards with valid enabled settings", async () => {
    const { repo, record, upsert } = setup([valid]);
    await expect(repo.insertMessageEvents([record])).resolves.toBe(1);
    expect(upsert).toHaveBeenCalledTimes(2); // member + day
  });

  it.each([
    ["out-of-range values", { ...valid, xpPerMessage: 0 }],
    ["a missing enabledAt", { ...valid, enabledAt: null }],
  ])(
    "treats %s as disabled and logs only the community id",
    async (_n, row) => {
      const { repo, record, upsert, logger } = setup([row]);
      await expect(repo.insertMessageEvents([record])).resolves.toBe(1);
      expect(upsert).not.toHaveBeenCalled();
      expect(logger.warn).toHaveBeenCalledTimes(1);
      expect(logger.warn).toHaveBeenCalledWith("xp_settings_invalid", {
        communityId: "c1",
      });
    },
  );

  it("does nothing without an enabled settings row", async () => {
    const { repo, record, upsert, tx } = setup([]);
    await expect(repo.insertMessageEvents([record])).resolves.toBe(1);
    expect(upsert).not.toHaveBeenCalled();
    expect(tx.$executeRaw).not.toHaveBeenCalled();
  });
});
