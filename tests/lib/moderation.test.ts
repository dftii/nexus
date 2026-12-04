import { describe, expect, it } from "vitest";
import { auditEventData } from "@/lib/audit";
import {
  formatDuration,
  moderationRequestSchema,
  sanitizeReason,
  TIMEOUT_MAX_SECONDS,
} from "@/lib/moderation";

const base = {
  requestId: "4f0d2f6c-8a2b-4c1d-9e3f-0a1b2c3d4e5f",
  targetDiscordId: "123456789012345678",
  reason: "Spamming links",
};

describe("moderationRequestSchema", () => {
  it("accepts a warning and a removal without a duration", () => {
    expect(
      moderationRequestSchema.safeParse({ ...base, actionType: "WARN" })
        .success,
    ).toBe(true);
    expect(
      moderationRequestSchema.safeParse({
        ...base,
        actionType: "TIMEOUT_REMOVE",
      }).success,
    ).toBe(true);
  });

  it.each([
    [59, false],
    [60, true],
    [TIMEOUT_MAX_SECONDS, true],
    [TIMEOUT_MAX_SECONDS + 1, false],
    [90.5, false],
    ["600", true],
  ])("timeout duration %s -> %s", (durationSeconds, ok) => {
    const result = moderationRequestSchema.safeParse({
      ...base,
      actionType: "TIMEOUT",
      durationSeconds,
    });
    expect(result.success).toBe(ok);
  });

  it("requires a duration for timeouts", () => {
    expect(
      moderationRequestSchema.safeParse({ ...base, actionType: "TIMEOUT" })
        .success,
    ).toBe(false);
  });

  it.each([
    "12345",
    "abc123456789012345678",
    "123456789012345678901",
    "",
    "<@123456789012345678>",
  ])("rejects target id %j", (targetDiscordId) => {
    expect(
      moderationRequestSchema.safeParse({
        ...base,
        actionType: "WARN",
        targetDiscordId,
      }).success,
    ).toBe(false);
  });

  it("rejects unknown actions, a bad request id and short or long reasons", () => {
    for (const input of [
      { ...base, actionType: "BAN" },
      { ...base, actionType: "WARN", requestId: "not-a-uuid" },
      { ...base, actionType: "WARN", reason: " \n\u0000 a " },
      { ...base, actionType: "WARN", reason: "x".repeat(513) },
    ]) {
      expect(moderationRequestSchema.safeParse(input).success).toBe(false);
    }
  });

  it("sanitizes the reason it returns", () => {
    const parsed = moderationRequestSchema.parse({
      ...base,
      actionType: "WARN",
      reason: "  rude\r\n\tin ‮general\u0007 ",
    });
    expect(parsed.reason).toBe("rude in general");
  });
});

describe("sanitizeReason", () => {
  it("removes control and invisible characters and collapses spaces", () => {
    expect(sanitizeReason("a\u0000b​c ⁦d⁩  e")).toBe("a b c d e");
  });
});

describe("formatDuration", () => {
  it("shows at most two units", () => {
    expect(formatDuration(60)).toBe("1 minute");
    expect(formatDuration(3_700)).toBe("1 hour 1 minute");
    expect(formatDuration(TIMEOUT_MAX_SECONDS)).toBe("28 days");
    expect(formatDuration(0)).toBe("0 seconds");
  });
});

describe("auditEventData", () => {
  it("keeps scalar metadata only, capped in size and count", () => {
    const row = auditEventData({
      communityId: "c1",
      actor: { type: "BOT" },
      action: "moderation.case.failed",
      entityType: "moderation_case",
      entityId: "case1",
      metadata: {
        ok: true,
        n: 3,
        bad: Number.NaN,
        long: "y".repeat(600),
        nested: { a: 1 } as unknown as string,
        ...Object.fromEntries(
          Array.from({ length: 30 }, (_, i) => [`k${i}`, i]),
        ),
      },
    });
    expect(row).toMatchObject({
      actorType: "BOT",
      actorUserId: null,
      correlationId: null,
    });
    expect(row.metadata.ok).toBe(true);
    expect(row.metadata.n).toBe(3);
    expect("bad" in row.metadata).toBe(false);
    expect("nested" in row.metadata).toBe(false);
    expect((row.metadata.long as string).length).toBe(512);
    expect(Object.keys(row.metadata).length).toBeLessThanOrEqual(20);
  });

  it("snapshots a user actor", () => {
    const row = auditEventData({
      communityId: "c1",
      actor: {
        type: "USER",
        userId: "u1",
        discordId: "123456789012345678",
        name: "Alex",
      },
      action: "xp.settings.updated",
      entityType: "community",
      entityId: "c1",
    });
    expect(row).toMatchObject({
      actorType: "USER",
      actorUserId: "u1",
      actorDiscordId: "123456789012345678",
      actorName: "Alex",
      metadata: {},
    });
  });
});
