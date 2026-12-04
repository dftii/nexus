import { randomUUID } from "node:crypto";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Prisma, PrismaClient } from "@/generated/prisma/client";
import { createAllowlist } from "@/bot/services/allowlist";
import { silentLogger } from "@/bot/services/logger";
import {
  createModerationExecutor,
  RETRY_DELAY_MS,
  STALE_RUNNING_MS,
  type Failure,
  type ModerationDiscord,
  type TargetMember,
} from "@/bot/services/moderation-executor";
import {
  createPrismaModerationRepository,
  type ModerationRepository,
} from "@/bot/services/moderation-repository";
import {
  MAX_MODERATION_ATTEMPTS,
  MODERATION_REQUEST_TTL_MS,
} from "@/lib/moderation";
import {
  createTestPrisma,
  hasTestDatabase,
  resetTestDatabase,
} from "../helpers/test-db";
import { createCommunity } from "./aggregation-helpers";

const NOW = new Date("2026-12-04T12:00:00.000Z");
const BOT = "323456789012345678";
const SECRET_REASON = "private reason text";

let idCounter = 0;
const nextId = () => `4${String(++idCounter).padStart(17, "0")}`;

describe.skipIf(!hasTestDatabase)("moderation executor (PostgreSQL)", () => {
  let db: PrismaClient;
  let clock: Date;
  let repository: ModerationRepository;
  let member: TargetMember;
  let discord: {
    guild: ReturnType<typeof vi.fn<ModerationDiscord["guild"]>>;
    fetchMember: ReturnType<typeof vi.fn<ModerationDiscord["fetchMember"]>>;
  };

  beforeEach(async () => {
    db ??= createTestPrisma();
    await resetTestDatabase(db);
    clock = NOW;
    repository = createPrismaModerationRepository(db);
    member = {
      username: "alice",
      isOwner: false,
      isAdministrator: false,
      botOutranks: true,
      timeoutUntil: null,
      setTimeout: vi.fn(async () => ({ ok: true as const })),
    };
    discord = {
      guild: vi.fn(() => ({ botUserId: BOT, canModerateMembers: true })),
      fetchMember: vi.fn(async () => ({ ok: true as const, member })),
    };
  });
  afterAll(async () => {
    await db?.$disconnect();
  });

  const executorFor = (
    guildIds: string[],
    repo: ModerationRepository = repository,
  ) =>
    createModerationExecutor({
      repository: repo,
      discord,
      allowlist: createAllowlist(guildIds),
      logger: silentLogger,
      now: () => clock,
    });

  async function setup(
    over: Partial<Prisma.ModerationCaseUncheckedCreateInput> = {},
  ) {
    const community = await createCommunity(db);
    const row = await makeCase(community.id, over);
    return {
      community,
      row,
      executor: executorFor([community.discordGuildId]),
    };
  }

  const makeCase = (
    communityId: string,
    over: Partial<Prisma.ModerationCaseUncheckedCreateInput> = {},
  ) =>
    db.moderationCase.create({
      data: {
        communityId,
        requestId: randomUUID(),
        actionType: "TIMEOUT",
        targetDiscordId: nextId(),
        reason: SECRET_REASON,
        durationSeconds: 3600,
        moderatorDiscordId: nextId(),
        moderatorName: "mod",
        createdAt: NOW,
        updatedAt: NOW,
        ...over,
      },
    });

  const caseOf = (id: string) =>
    db.moderationCase.findUniqueOrThrow({ where: { id } });
  const auditOf = (id: string) =>
    db.auditEvent.findMany({
      where: { correlationId: id },
      orderBy: { createdAt: "asc" },
    });

  describe("lifecycle", () => {
    it("TIMEOUT: timeoutUntil stored, SUCCEEDED, audit event written by the BOT without the reason", async () => {
      const { row, community, executor } = await setup();
      await executor.runOnce();

      const done = await caseOf(row.id);
      expect(done).toMatchObject({
        status: "SUCCEEDED",
        attempts: 1,
        retryable: false,
        errorCode: null,
        targetUsername: "alice",
        timeoutUntil: new Date(NOW.getTime() + 3600_000),
        startedAt: NOW,
        completedAt: NOW,
      });
      expect(member.setTimeout).toHaveBeenCalledTimes(1);
      const events = await auditOf(row.id);
      expect(events).toHaveLength(1);
      expect(events[0]).toMatchObject({
        communityId: community.id,
        actorType: "BOT",
        actorUserId: null,
        action: "moderation.case.succeeded",
        entityType: "moderation_case",
        entityId: row.id,
        correlationId: row.id,
        metadata: {
          actionType: "TIMEOUT",
          errorCode: null,
          outcome: "applied",
        },
      });
      expect(JSON.stringify(events)).not.toContain(SECRET_REASON);
    });

    it("WARN and TIMEOUT_REMOVE (already absent) succeed without a Discord write", async () => {
      const community = await createCommunity(db);
      const warn = await makeCase(community.id, {
        actionType: "WARN",
        durationSeconds: null,
      });
      const remove = await makeCase(community.id, {
        actionType: "TIMEOUT_REMOVE",
        durationSeconds: null,
      });
      await executorFor([community.discordGuildId]).runOnce();
      expect(member.setTimeout).not.toHaveBeenCalled();
      expect(await caseOf(warn.id)).toMatchObject({ status: "SUCCEEDED" });
      expect(await caseOf(remove.id)).toMatchObject({ status: "SUCCEEDED" });
      expect((await auditOf(remove.id))[0]?.metadata).toMatchObject({
        outcome: "already_not_timed_out",
      });
    });

    it("a failed check is FAILED with its code and a failed audit event", async () => {
      const { row, executor } = await setup();
      member.isAdministrator = true;
      await executor.runOnce();
      expect(await caseOf(row.id)).toMatchObject({
        status: "FAILED",
        errorCode: "TARGET_IS_ADMIN",
        retryable: false,
        errorMessage: expect.stringContaining("Administrator"),
        targetUsername: "alice",
      });
      expect((await auditOf(row.id)).map((e) => e.action)).toEqual([
        "moderation.case.failed",
      ]);
    });

    it("an expired PENDING request is FAILED REQUEST_EXPIRED with no Discord call", async () => {
      const { row, executor } = await setup({
        createdAt: new Date(NOW.getTime() - MODERATION_REQUEST_TTL_MS - 1),
      });
      await executor.runOnce();
      expect(await caseOf(row.id)).toMatchObject({
        status: "FAILED",
        errorCode: "REQUEST_EXPIRED",
        attempts: 0,
      });
      expect(discord.guild).not.toHaveBeenCalled();
      expect(discord.fetchMember).not.toHaveBeenCalled();
    });
  });

  describe("claims and exclusivity", () => {
    it("two executors on the same case: exactly one Discord write", async () => {
      const { community, row } = await setup();
      member.setTimeout = vi.fn(async () => {
        await new Promise((r) => setTimeout(r, 50));
        return { ok: true as const };
      });
      const a = executorFor([community.discordGuildId]);
      const b = executorFor(
        [community.discordGuildId],
        createPrismaModerationRepository(db),
      );
      await Promise.all([a.runOnce(), b.runOnce()]);
      expect(member.setTimeout).toHaveBeenCalledTimes(1);
      expect(discord.fetchMember).toHaveBeenCalledTimes(1);
      expect(await caseOf(row.id)).toMatchObject({
        status: "SUCCEEDED",
        attempts: 1,
      });
      expect(await auditOf(row.id)).toHaveLength(1);
    });

    it("concurrent claims: exactly one wins", async () => {
      const { row } = await setup();
      const policy = { maxAttempts: 3, retryBefore: NOW };
      const results = await Promise.all(
        Array.from({ length: 6 }, () =>
          repository.claim(row.id, "PENDING", policy, NOW),
        ),
      );
      expect(results.filter(Boolean)).toHaveLength(1);
      expect(await caseOf(row.id)).toMatchObject({
        status: "RUNNING",
        attempts: 1,
      });
    });

    it("a lost completion writes no audit event", async () => {
      const { row } = await setup();
      const done = await repository.complete(
        row,
        "RUNNING", // it is PENDING
        { status: "SUCCEEDED", retryable: false, outcome: "applied" },
        NOW,
      );
      expect(done).toBe(false);
      expect(await caseOf(row.id)).toMatchObject({ status: "PENDING" });
      expect(await auditOf(row.id)).toHaveLength(0);
    });
  });

  describe("database guarantees", () => {
    it("a duplicate request_id in the same community is rejected (unique index)", async () => {
      const community = await createCommunity(db);
      const requestId = randomUUID();
      await makeCase(community.id, { requestId });
      await expect(makeCase(community.id, { requestId })).rejects.toMatchObject(
        { code: "P2002" },
      );
      // the same id in another community is a different request
      const other = await createCommunity(db);
      await expect(makeCase(other.id, { requestId })).resolves.toBeDefined();
    });

    it("one in-flight TIMEOUT/REMOVE per target; warnings and finished cases do not block", async () => {
      const community = await createCommunity(db);
      const target = nextId();
      const first = await makeCase(community.id, { targetDiscordId: target });
      await expect(
        makeCase(community.id, {
          targetDiscordId: target,
          actionType: "TIMEOUT_REMOVE",
          durationSeconds: null,
        }),
      ).rejects.toMatchObject({ code: "P2002" });
      await expect(
        makeCase(community.id, {
          targetDiscordId: target,
          actionType: "WARN",
          durationSeconds: null,
        }),
      ).resolves.toBeDefined();
      await db.moderationCase.update({
        where: { id: first.id },
        data: { status: "SUCCEEDED" },
      });
      await expect(
        makeCase(community.id, { targetDiscordId: target }),
      ).resolves.toBeDefined();
    });

    it("audit rows can be inserted but never updated or deleted", async () => {
      const { row, executor } = await setup();
      await executor.runOnce();
      await expect(
        db.$executeRawUnsafe(`UPDATE "audit_events" SET "action" = 'x'`),
      ).rejects.toThrow(/append-only/);
      await expect(
        db.$executeRawUnsafe(`DELETE FROM "audit_events"`),
      ).rejects.toThrow(/append-only/);
      await expect(
        db.auditEvent.updateMany({ data: { action: "x" } }),
      ).rejects.toThrow();
      expect(await auditOf(row.id)).toHaveLength(1);
    });

    it("request fields are immutable; outcome fields are not", async () => {
      const { row } = await setup();
      for (const data of [
        { reason: "changed" },
        { targetDiscordId: nextId() },
        { durationSeconds: 120 },
        { actionType: "WARN" as const, durationSeconds: null },
        { moderatorName: "someone else" },
        { requestId: randomUUID() },
      ]) {
        await expect(
          db.moderationCase.update({ where: { id: row.id }, data }),
        ).rejects.toThrow(/immutable/);
      }
      await expect(
        db.moderationCase.update({
          where: { id: row.id },
          data: { status: "RUNNING", errorCode: "X", targetUsername: "n" },
        }),
      ).resolves.toBeDefined();
    });

    it("completion and audit event are one transaction: a failing audit insert rolls the status back", async () => {
      const { row, executor } = await setup();
      await db.$executeRawUnsafe(`
        CREATE FUNCTION "test_fail_audit"() RETURNS trigger AS $$
        BEGIN RAISE EXCEPTION 'audit insert failed'; END; $$ LANGUAGE plpgsql`);
      await db.$executeRawUnsafe(`
        CREATE TRIGGER "test_fail_audit" BEFORE INSERT ON "audit_events"
        FOR EACH ROW EXECUTE FUNCTION "test_fail_audit"()`);
      try {
        const summary = await executor.runOnce();
        expect(summary).toMatchObject({ errors: 1, succeeded: 0 });
      } finally {
        await db.$executeRawUnsafe(
          `DROP TRIGGER "test_fail_audit" ON "audit_events"`,
        );
        await db.$executeRawUnsafe(`DROP FUNCTION "test_fail_audit"()`);
      }
      // claimed (RUNNING) but never completed: no half-written outcome
      expect(await caseOf(row.id)).toMatchObject({
        status: "RUNNING",
        completedAt: null,
        errorCode: null,
        targetUsername: null,
      });
      expect(await auditOf(row.id)).toHaveLength(0);
    });
  });

  describe("restart recovery", () => {
    it("stale RUNNING -> UNCERTAIN INTERRUPTED with an audit event; fresh RUNNING is left alone", async () => {
      const community = await createCommunity(db);
      const stale = await makeCase(community.id, {
        status: "RUNNING",
        attempts: 1,
        updatedAt: new Date(NOW.getTime() - STALE_RUNNING_MS - 1000),
      });
      const fresh = await makeCase(community.id, {
        status: "RUNNING",
        attempts: 1,
        updatedAt: new Date(NOW.getTime() - 1000),
      });
      await executorFor([community.discordGuildId]).runOnce();
      expect(await caseOf(stale.id)).toMatchObject({
        status: "UNCERTAIN",
        errorCode: "INTERRUPTED",
        retryable: false,
      });
      expect(await caseOf(fresh.id)).toMatchObject({ status: "RUNNING" });
      expect((await auditOf(stale.id))[0]).toMatchObject({
        action: "moderation.case.uncertain",
        metadata: { errorCode: "INTERRUPTED", outcome: "interrupted" },
      });
      expect(member.setTimeout).not.toHaveBeenCalled();
    });

    it("PENDING survives a restart: a brand new executor processes it", async () => {
      const { row, community } = await setup({
        createdAt: new Date(NOW.getTime() - 5 * 60_000),
      });
      await executorFor([community.discordGuildId]).runOnce();
      expect(await caseOf(row.id)).toMatchObject({ status: "SUCCEEDED" });
    });
  });

  describe("retries", () => {
    const rateLimited: Failure = {
      ok: false,
      status: "FAILED",
      errorCode: "RATE_LIMITED",
      retryable: true,
    };

    it("429 is retried after the delay, bounded to the maximum number of attempts", async () => {
      const { row, executor } = await setup();
      member.setTimeout = vi.fn(async () => rateLimited);
      await executor.runOnce();
      expect(await caseOf(row.id)).toMatchObject({
        status: "FAILED",
        errorCode: "RATE_LIMITED",
        retryable: true,
        attempts: 1,
      });

      // not yet due
      await executor.runOnce();
      expect(member.setTimeout).toHaveBeenCalledTimes(1);

      for (let i = 2; i <= MAX_MODERATION_ATTEMPTS + 2; i++) {
        clock = new Date(clock.getTime() + RETRY_DELAY_MS + 1);
        await executor.runOnce();
      }
      expect(member.setTimeout).toHaveBeenCalledTimes(MAX_MODERATION_ATTEMPTS);
      expect(await caseOf(row.id)).toMatchObject({
        status: "FAILED",
        attempts: MAX_MODERATION_ATTEMPTS,
      });
    });

    it("a retry that succeeds clears the error and records SUCCEEDED", async () => {
      const { row, executor } = await setup();
      member.setTimeout = vi
        .fn<TargetMember["setTimeout"]>()
        .mockResolvedValueOnce(rateLimited)
        .mockResolvedValue({ ok: true });
      await executor.runOnce();
      clock = new Date(clock.getTime() + RETRY_DELAY_MS + 1);
      await executor.runOnce();
      expect(await caseOf(row.id)).toMatchObject({
        status: "SUCCEEDED",
        attempts: 2,
        errorCode: null,
        errorMessage: null,
        retryable: false,
      });
      expect((await auditOf(row.id)).map((e) => e.action)).toEqual([
        "moderation.case.failed",
        "moderation.case.succeeded",
      ]);
    });

    it("a retry blocked by a newer in-flight request for the member stays FAILED", async () => {
      const { row, community } = await setup({
        status: "FAILED",
        retryable: true,
        attempts: 1,
        errorCode: "RATE_LIMITED",
        updatedAt: new Date(NOW.getTime() - RETRY_DELAY_MS - 1),
      });
      await makeCase(community.id, { targetDiscordId: row.targetDiscordId });
      const claimed = await repository.claim(
        row.id,
        "FAILED",
        {
          maxAttempts: MAX_MODERATION_ATTEMPTS,
          retryBefore: new Date(NOW.getTime() - RETRY_DELAY_MS),
        },
        NOW,
      );
      expect(claimed).toBe(false);
      expect(await caseOf(row.id)).toMatchObject({ status: "FAILED" });
    });

    it("UNCONFIRMED is UNCERTAIN and never retried", async () => {
      const { row, executor } = await setup();
      member.setTimeout = vi.fn(async () => ({
        ok: false as const,
        status: "UNCERTAIN" as const,
        errorCode: "UNCONFIRMED" as const,
        retryable: false,
      }));
      await executor.runOnce();
      clock = new Date(clock.getTime() + 10 * RETRY_DELAY_MS);
      await executor.runOnce();
      await executor.runOnce();
      expect(member.setTimeout).toHaveBeenCalledTimes(1);
      expect(await caseOf(row.id)).toMatchObject({
        status: "UNCERTAIN",
        errorCode: "UNCONFIRMED",
      });
    });
  });

  describe("verification of UNCERTAIN cases", () => {
    const until = new Date(NOW.getTime() + 3600_000);

    it("applied -> SUCCEEDED with a verified audit event; checked only once", async () => {
      const { row, executor } = await setup({
        status: "UNCERTAIN",
        attempts: 1,
        timeoutUntil: until,
        errorCode: "UNCONFIRMED",
      });
      member.timeoutUntil = new Date(until.getTime() + 400);
      await executor.runOnce();
      expect(await caseOf(row.id)).toMatchObject({
        status: "SUCCEEDED",
        errorCode: null,
        verifiedAt: NOW,
      });
      expect((await auditOf(row.id))[0]).toMatchObject({
        action: "moderation.case.verified",
        metadata: { applied: true, outcome: "applied" },
      });
      await executor.runOnce();
      expect(discord.fetchMember).toHaveBeenCalledTimes(1);
      expect(member.setTimeout).not.toHaveBeenCalled();
    });

    it("not applied -> stays UNCERTAIN with verifiedAt set, never re-executed", async () => {
      const { row, executor } = await setup({
        status: "UNCERTAIN",
        attempts: 1,
        timeoutUntil: until,
      });
      member.timeoutUntil = null;
      await executor.runOnce();
      await executor.runOnce();
      expect(await caseOf(row.id)).toMatchObject({
        status: "UNCERTAIN",
        verifiedAt: NOW,
      });
      expect((await auditOf(row.id)).map((e) => e.metadata)).toEqual([
        expect.objectContaining({ applied: false, outcome: "not_applied" }),
      ]);
      expect(discord.fetchMember).toHaveBeenCalledTimes(1);
      expect(member.setTimeout).not.toHaveBeenCalled();
    });

    it("skips cases already resolved by a moderator, WARN cases and non-allowlisted guilds", async () => {
      const community = await createCommunity(db);
      const other = await createCommunity(db);
      const resolved = await makeCase(community.id, {
        status: "UNCERTAIN",
        timeoutUntil: until,
        resolvedAt: NOW,
      });
      const warn = await makeCase(community.id, {
        status: "UNCERTAIN",
        actionType: "WARN",
        durationSeconds: null,
      });
      const foreign = await makeCase(other.id, {
        status: "UNCERTAIN",
        timeoutUntil: until,
      });
      await executorFor([community.discordGuildId]).runOnce();
      expect(discord.fetchMember).not.toHaveBeenCalled();
      for (const c of [resolved, warn, foreign]) {
        expect(await caseOf(c.id)).toMatchObject({
          status: "UNCERTAIN",
          verifiedAt: null,
        });
      }
    });
  });

  describe("tenant isolation", () => {
    it("every case is executed with its OWN community's guild", async () => {
      const a = await createCommunity(db, "a");
      const b = await createCommunity(db, "b");
      const caseA = await makeCase(a.id);
      const caseB = await makeCase(b.id);
      const used: Array<[string, string]> = [];
      discord.fetchMember.mockImplementation(async (guildId, userId) => {
        used.push([guildId, userId]);
        return { ok: true as const, member };
      });
      await executorFor([a.discordGuildId, b.discordGuildId]).runOnce();
      expect(used).toEqual(
        expect.arrayContaining([
          [a.discordGuildId, caseA.targetDiscordId],
          [b.discordGuildId, caseB.targetDiscordId],
        ]),
      );
      expect(used).toHaveLength(2);
    });

    it("a community whose guild is not allowlisted fails GUILD_NOT_ALLOWED while the other runs", async () => {
      const a = await createCommunity(db, "a");
      const b = await createCommunity(db, "b");
      const caseA = await makeCase(a.id);
      const caseB = await makeCase(b.id);
      await executorFor([a.discordGuildId]).runOnce();
      expect(await caseOf(caseA.id)).toMatchObject({ status: "SUCCEEDED" });
      expect(await caseOf(caseB.id)).toMatchObject({
        status: "FAILED",
        errorCode: "GUILD_NOT_ALLOWED",
        retryable: false,
        attempts: 0,
      });
      expect(discord.fetchMember).toHaveBeenCalledTimes(1);
      expect(discord.fetchMember).toHaveBeenCalledWith(
        a.discordGuildId,
        caseA.targetDiscordId,
      );
      expect(discord.guild).not.toHaveBeenCalledWith(b.discordGuildId);
    });
  });
});
