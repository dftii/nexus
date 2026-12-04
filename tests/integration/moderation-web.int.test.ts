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

// The web module reads getDb() and the active community; point them at the
// disposable test database and a controllable viewer.
const holder = vi.hoisted(() => ({
  db: null as unknown,
  community: null as unknown,
}));
vi.mock("@/server/db", () => ({ getDb: () => holder.db }));
vi.mock("@/server/communities", () => ({
  getActiveCommunity: async () => holder.community,
}));

import { DEFAULT_CASE_FILTERS } from "@/lib/moderation-params";
import {
  addCorrection,
  createCase,
  resolveCase,
} from "@/server/moderation/mutations";
import { loadCaseDetail, loadOverview } from "@/server/moderation/queries";

const NOW = new Date("2026-12-04T12:00:00.000Z");
const T1 = "111111111111111111";
const T2 = "222222222222222222";

describe.skipIf(!hasTestDatabase)("moderation web side (PostgreSQL)", () => {
  let db: PrismaClient;
  let A = "";
  let B = "";
  let U1 = ""; // owner of A
  let U2 = ""; // owner of B
  let seq = 0;

  const request = (over: Record<string, unknown> = {}) => ({
    requestId: crypto.randomUUID(),
    actionType: "WARN",
    targetDiscordId: T1,
    reason: "Spamming links",
    ...over,
  });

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

  /** A case written directly (as the bot's lifecycle would leave it). */
  function seedCase(communityId: string, over: Record<string, unknown> = {}) {
    const n = ++seq;
    return db.moderationCase.create({
      data: {
        communityId,
        requestId: crypto.randomUUID(),
        actionType: "WARN",
        targetDiscordId: T1,
        reason: `reason ${n}`,
        moderatorDiscordId: "d_u1",
        moderatorName: "u1",
        status: "SUCCEEDED",
        createdAt: new Date(NOW.getTime() - n * 60_000),
        ...over,
      },
    });
  }

  const counts = async () => ({
    cases: await db.moderationCase.count(),
    audit: await db.auditEvent.count(),
  });

  beforeAll(() => {
    db = createTestPrisma();
    holder.db = db;
  });
  afterAll(async () => {
    await db.$disconnect();
  });

  beforeEach(async () => {
    await resetTestDatabase(db);
    seq = 0;
    const [a, b] = await Promise.all(
      ["A", "B"].map((name) =>
        db.community.create({
          data: { discordGuildId: `guild_${name}`, name, botConnectedAt: NOW },
        }),
      ),
    );
    A = a!.id;
    B = b!.id;
    const user = (n: string) =>
      db.user.create({
        data: { username: n, displayName: n, discordId: `d_${n}` },
      });
    U1 = (await user("u1")).id;
    U2 = (await user("u2")).id;
    viewAs(A, "OWNER");
  });

  describe("createCase", () => {
    it("writes the case and its audit event together", async () => {
      const input = request({ reason: "  Spamming\tlinks\n" });
      const result = await createCase(U1, input);
      expect(result.status).toBe("ok");

      const row = await db.moderationCase.findFirstOrThrow();
      expect(row).toMatchObject({
        id: "caseId" in result ? result.caseId : undefined,
        communityId: A,
        requestId: input.requestId,
        actionType: "WARN",
        status: "PENDING",
        targetDiscordId: T1,
        reason: "Spamming links",
        durationSeconds: null,
        moderatorId: U1,
        moderatorDiscordId: "d_u1",
        moderatorName: "u1",
        attempts: 0,
      });
      const events = await db.auditEvent.findMany();
      expect(events).toHaveLength(1);
      expect(events[0]).toMatchObject({
        communityId: A,
        actorType: "USER",
        actorUserId: U1,
        actorDiscordId: "d_u1",
        action: "moderation.warn.requested",
        entityType: "moderation_case",
        entityId: row.id,
        correlationId: row.id,
        metadata: {
          actionType: "WARN",
          targetDiscordId: T1,
          durationSeconds: null,
          reason: "Spamming links",
        },
      });
    });

    it("an invalid foreign key rolls the case back with its audit event", async () => {
      // Unknown user: userActor fails before anything is written.
      expect((await createCase("nope", request())).status).toBe("error");
      expect(await counts()).toEqual({ cases: 0, audit: 0 });
    });

    it("a repeated requestId returns the same case and writes nothing new", async () => {
      const input = request();
      const first = await createCase(U1, input);
      const second = await createCase(U1, input);
      expect(second).toEqual(first);
      expect(await counts()).toEqual({ cases: 1, audit: 1 });
    });

    it("refuses a second in-flight timeout or removal for the same member, but not a warning", async () => {
      const timeout = await createCase(
        U1,
        request({ actionType: "TIMEOUT", durationSeconds: 3600 }),
      );
      expect(timeout.status).toBe("ok");

      for (const actionType of ["TIMEOUT", "TIMEOUT_REMOVE"]) {
        const extra = actionType === "TIMEOUT" ? { durationSeconds: 60 } : {};
        expect(await createCase(U1, request({ actionType, ...extra }))).toEqual(
          {
            status: "error",
            code: "in_progress",
          },
        );
      }
      expect(await counts()).toEqual({ cases: 1, audit: 1 });

      expect((await createCase(U1, request())).status).toBe("ok"); // WARN
      expect(
        (
          await createCase(
            U1,
            request({
              actionType: "TIMEOUT",
              targetDiscordId: T2,
              durationSeconds: 60,
            }),
          )
        ).status,
      ).toBe("ok"); // another member

      await db.moderationCase.update({
        where: { id: (timeout as { caseId: string }).caseId },
        data: { status: "SUCCEEDED" },
      });
      expect(
        (await createCase(U1, request({ actionType: "TIMEOUT_REMOVE" })))
          .status,
      ).toBe("ok");
    });

    it("the same member in another community is independent", async () => {
      await createCase(
        U1,
        request({ actionType: "TIMEOUT", durationSeconds: 60 }),
      );
      viewAs(B, "OWNER");
      expect(
        (
          await createCase(
            U2,
            request({ actionType: "TIMEOUT", durationSeconds: 60 }),
          )
        ).status,
      ).toBe("ok");
    });

    it.each(["ADMIN", "OWNER"])("accepts %s", async (role) => {
      viewAs(A, role);
      expect((await createCase(U1, request())).status).toBe("ok");
    });

    it.each(["MODERATOR", "MEMBER"])(
      "rejects %s and writes nothing",
      async (role) => {
        viewAs(A, role);
        expect(await createCase(U1, request())).toEqual({
          status: "error",
          code: "forbidden",
        });
        expect(await counts()).toEqual({ cases: 0, audit: 0 });
      },
    );

    it("takes the community from the session, ignoring one in the input", async () => {
      await createCase(U1, request({ communityId: B }));
      expect((await db.moderationCase.findFirstOrThrow()).communityId).toBe(A);
    });

    it.each([
      [59, false],
      [60, true],
      [2_419_200, true],
      [2_419_201, false],
    ])(
      "timeout duration %d seconds is accepted: %s",
      async (seconds, accepted) => {
        const result = await createCase(
          U1,
          request({ actionType: "TIMEOUT", durationSeconds: seconds }),
        );
        expect(result.status).toBe(accepted ? "ok" : "error");
        expect(await db.moderationCase.count()).toBe(accepted ? 1 : 0);
        if (accepted) {
          expect(
            (await db.moderationCase.findFirstOrThrow()).durationSeconds,
          ).toBe(seconds);
        }
      },
    );

    it("sanitizes and bounds the reason", async () => {
      const ok = await createCase(U1, request({ reason: "a\u0000b‮c​d  e" }));
      expect(ok.status).toBe("ok");
      expect((await db.moderationCase.findFirstOrThrow()).reason).toBe(
        "a b c d e",
      );

      for (const reason of ["", "  ", "ab", "x".repeat(513)]) {
        expect(
          await createCase(U1, request({ reason, targetDiscordId: T2 })),
        ).toMatchObject({
          code: "invalid",
        });
      }
      expect(
        (
          await createCase(
            U1,
            request({ reason: "x".repeat(512), targetDiscordId: T2 }),
          )
        ).status,
      ).toBe("ok");
      expect(await db.moderationCase.count()).toBe(2);
    });
  });

  describe("reading", () => {
    it("paginates newest first with a stable order, 25 per page", async () => {
      const same = new Date(NOW.getTime() - 1_000);
      for (let i = 0; i < 30; i++) {
        await seedCase(A, {
          createdAt: i < 5 ? same : new Date(NOW.getTime() - i * 60_000),
        });
      }
      await seedCase(B);
      const page1 = await loadOverview(A, DEFAULT_CASE_FILTERS, true, NOW);
      const page2 = await loadOverview(
        A,
        { ...DEFAULT_CASE_FILTERS, page: 2 },
        true,
        NOW,
      );
      expect(page1.total).toBe(30);
      expect(page1.cases).toHaveLength(25);
      expect(page1.hasNextPage).toBe(true);
      expect(page2.cases).toHaveLength(5);
      expect(page2.hasNextPage).toBe(false);

      const ids = [...page1.cases, ...page2.cases].map((c) => c.id);
      expect(new Set(ids).size).toBe(30); // no row repeated or skipped
      const times = [...page1.cases, ...page2.cases].map((c) =>
        c.createdAt.getTime(),
      );
      expect(times).toEqual([...times].sort((x, y) => y - x));
      // Ties on createdAt are broken by id, descending.
      const tied = page1.cases.filter(
        (c) => c.createdAt.getTime() === same.getTime(),
      );
      expect(tied.map((c) => c.id)).toEqual(
        tied
          .map((c) => c.id)
          .sort()
          .reverse(),
      );
      expect(
        (await loadOverview(A, { ...DEFAULT_CASE_FILTERS, page: 9 }, true, NOW))
          .cases,
      ).toEqual([]);
    });

    it("filters by action, status and UTC date range", async () => {
      await seedCase(A, {
        createdAt: new Date("2026-11-30T23:59:59.999Z"),
        reason: "edge-in",
      });
      await seedCase(A, {
        createdAt: new Date("2026-12-01T00:00:00.000Z"),
        reason: "start",
      });
      await seedCase(A, {
        createdAt: new Date("2026-12-02T10:00:00.000Z"),
        reason: "mid",
        status: "FAILED",
      });
      await seedCase(A, {
        createdAt: new Date("2026-12-03T23:59:59.999Z"),
        reason: "end",
        actionType: "TIMEOUT",
        durationSeconds: 60,
      });
      await seedCase(A, {
        createdAt: new Date("2026-12-04T00:00:00.000Z"),
        reason: "edge-out",
      });
      const list = async (f: Record<string, unknown>) =>
        (
          await loadOverview(A, { ...DEFAULT_CASE_FILTERS, ...f }, true, NOW)
        ).cases.map((c) => c.reason);

      expect(await list({ from: "2026-12-01", to: "2026-12-03" })).toEqual([
        "end",
        "mid",
        "start",
      ]);
      expect(await list({ from: "2026-12-04" })).toEqual(["edge-out"]);
      expect(await list({ to: "2026-11-30" })).toEqual(["edge-in"]);
      expect(await list({ status: "FAILED" })).toEqual(["mid"]);
      expect(await list({ action: "TIMEOUT" })).toEqual(["end"]);
      expect(await list({ action: "TIMEOUT", status: "FAILED" })).toEqual([]);
    });

    it("searches the Discord id and the recorded username, case-insensitively, as plain text", async () => {
      await seedCase(A, {
        targetDiscordId: T1,
        targetUsername: "AdaLovelace",
        reason: "ada",
      });
      await seedCase(A, {
        targetDiscordId: T2,
        targetUsername: "grace_h",
        reason: "grace",
      });
      await seedCase(A, {
        targetDiscordId: "333333333333333333",
        reason: "nameless",
      });
      await seedCase(B, {
        targetDiscordId: T1,
        targetUsername: "AdaLovelace",
        reason: "other community",
      });
      const find = async (q: string) =>
        (
          await loadOverview(A, { ...DEFAULT_CASE_FILTERS, q }, true, NOW)
        ).cases.map((c) => c.reason);

      expect(await find("lovelace")).toEqual(["ada"]);
      expect(await find("ADA")).toEqual(["ada"]);
      expect(await find("222222")).toEqual(["grace"]);
      expect(await find(T1)).toEqual(["ada"]);
      expect(await find("nobody")).toEqual([]);
      // % and _ are matched literally, never as wildcards.
      expect(await find("%")).toEqual([]);
      expect(await find("grace_h")).toEqual(["grace"]);
      expect(await find("grace%h")).toEqual([]);
      expect(await find("\\")).toEqual([]);
    });

    it("counts stats and derives active timeouts", async () => {
      const day = 86_400_000;
      const future = new Date(NOW.getTime() + day);
      // Active: confirmed, not over, never removed.
      const active = await seedCase(A, {
        actionType: "TIMEOUT",
        durationSeconds: 3600,
        targetDiscordId: T1,
        timeoutUntil: future,
        targetUsername: "ada",
      });
      // Removed afterwards.
      await seedCase(A, {
        actionType: "TIMEOUT",
        durationSeconds: 3600,
        targetDiscordId: T2,
        timeoutUntil: future,
        createdAt: new Date(NOW.getTime() - 3 * 3_600_000),
      });
      await seedCase(A, {
        actionType: "TIMEOUT_REMOVE",
        targetDiscordId: T2,
        createdAt: new Date(NOW.getTime() - 3_600_000),
      });
      // Already over, still pending, failed, and another community's.
      await seedCase(A, {
        actionType: "TIMEOUT",
        durationSeconds: 60,
        targetDiscordId: "333333333333333333",
        timeoutUntil: new Date(NOW.getTime() - 1000),
      });
      await seedCase(A, {
        actionType: "TIMEOUT",
        durationSeconds: 60,
        targetDiscordId: "444444444444444444",
        status: "PENDING",
        timeoutUntil: future,
      });
      await seedCase(A, { status: "FAILED" });
      await seedCase(A, {
        status: "FAILED",
        createdAt: new Date(NOW.getTime() - 30 * day),
      });
      await seedCase(A, { status: "UNCERTAIN" });
      await seedCase(A, { status: "UNCERTAIN", resolvedAt: NOW });
      await seedCase(A, {
        status: "RUNNING",
        actionType: "TIMEOUT_REMOVE",
        targetDiscordId: "555555555555555555",
      });
      await seedCase(A); // a recent warning
      await seedCase(A, { createdAt: new Date(NOW.getTime() - 10 * day) });
      await seedCase(B, {
        actionType: "TIMEOUT",
        durationSeconds: 60,
        timeoutUntil: future,
      });

      const { stats } = await loadOverview(A, DEFAULT_CASE_FILTERS, true, NOW);
      expect(stats.activeTimeouts.map((t) => t.caseId)).toEqual([active.id]);
      expect(stats.inProgress).toBe(2); // PENDING + RUNNING
      expect(stats.needsAttention).toBe(2); // unresolved UNCERTAIN + FAILED within 7 days
      expect(stats.totalCases).toBe(12);
      expect(stats.warningsLast7Days).toBe(1); // not the old one, not the failed one
    });

    it("isolates tenants: another community's case is not found by id", async () => {
      const foreign = await seedCase(B, {
        status: "UNCERTAIN",
        reason: "secret",
      });
      await db.auditEvent.create({
        data: {
          communityId: B,
          actorType: "BOT",
          action: "moderation.case.uncertain",
          entityType: "moderation_case",
          entityId: foreign.id,
        },
      });

      const detail = await loadCaseDetail(A, foreign.id, true);
      expect(detail).toEqual({
        canManage: true,
        case: null,
        previous: [],
        events: [],
      });
      expect(
        (await loadOverview(A, DEFAULT_CASE_FILTERS, true, NOW)).cases,
      ).toEqual([]);
      expect(await resolveCase(U1, foreign.id, "applied", NOW)).toMatchObject({
        code: "not_found",
      });
      expect(await addCorrection(U1, foreign.id, "sneaky note")).toMatchObject({
        code: "not_found",
      });

      const untouched = await db.moderationCase.findUniqueOrThrow({
        where: { id: foreign.id },
      });
      expect(untouched.status).toBe("UNCERTAIN");
      expect(untouched.resolvedAt).toBeNull();
      expect(await db.auditEvent.count()).toBe(1);
    });

    it("loads the member's other cases and the case's own events, in the community", async () => {
      const mine = await seedCase(A, { targetDiscordId: T1 });
      const older = await seedCase(A, { targetDiscordId: T1 });
      await seedCase(A, { targetDiscordId: T2 });
      await seedCase(B, { targetDiscordId: T1 });
      await db.auditEvent.createMany({
        data: [
          {
            communityId: A,
            actorType: "BOT",
            action: "moderation.case.succeeded",
            entityType: "moderation_case",
            entityId: mine.id,
          },
          {
            communityId: A,
            actorType: "BOT",
            action: "moderation.case.succeeded",
            entityType: "moderation_case",
            entityId: older.id,
          },
        ],
      });
      const detail = await loadCaseDetail(A, mine.id, false);
      expect(detail.case?.id).toBe(mine.id);
      expect(detail.previous.map((c) => c.id)).toEqual([older.id]);
      expect(detail.events).toHaveLength(1);
    });

    it("never returns the stored error text, only the safe message for the code", async () => {
      const row = await seedCase(A, {
        status: "FAILED",
        errorCode: "RATE_LIMITED",
        errorMessage: "token=abc secret raw body",
      });
      const { case: view } = await loadCaseDetail(A, row.id, true);
      expect(view?.safeError).toMatch(/slow down/);
      expect(JSON.stringify(view)).not.toContain("secret raw body");
    });
  });

  describe("resolveCase", () => {
    it("resolves an UNCERTAIN case once; the second attempt is rejected", async () => {
      const row = await seedCase(A, {
        status: "UNCERTAIN",
        actionType: "TIMEOUT",
        durationSeconds: 60,
      });
      expect(await resolveCase(U1, row.id, "applied", NOW)).toEqual({
        status: "ok",
      });

      const after = await db.moderationCase.findUniqueOrThrow({
        where: { id: row.id },
      });
      expect(after).toMatchObject({
        status: "SUCCEEDED",
        resolvedById: U1,
        retryable: false,
      });
      expect(after.resolvedAt).toEqual(NOW);
      const events = await db.auditEvent.findMany();
      expect(events).toHaveLength(1);
      expect(events[0]).toMatchObject({
        action: "moderation.case.resolved",
        entityId: row.id,
        metadata: { choice: "applied", actionType: "TIMEOUT" },
      });

      expect(await resolveCase(U1, row.id, "not_applied", NOW)).toMatchObject({
        code: "already_resolved",
      });
      expect(
        (await db.moderationCase.findUniqueOrThrow({ where: { id: row.id } }))
          .status,
      ).toBe("SUCCEEDED");
      expect(await db.auditEvent.count()).toBe(1);
    });

    it("'not applied' makes it a non-retryable failure", async () => {
      const row = await seedCase(A, { status: "UNCERTAIN", retryable: true });
      await resolveCase(U1, row.id, "not_applied", NOW);
      expect(
        await db.moderationCase.findUniqueOrThrow({ where: { id: row.id } }),
      ).toMatchObject({
        status: "FAILED",
        retryable: false,
        resolvedById: U1,
      });
    });

    it("two concurrent resolutions: exactly one wins and one audit event exists", async () => {
      const row = await seedCase(A, { status: "UNCERTAIN" });
      const results = await Promise.all([
        resolveCase(U1, row.id, "applied", NOW),
        resolveCase(U1, row.id, "not_applied", NOW),
      ]);
      expect(results.filter((r) => r.status === "ok")).toHaveLength(1);
      expect(await db.auditEvent.count()).toBe(1);
    });

    it.each(["SUCCEEDED", "FAILED", "PENDING", "RUNNING"] as const)(
      "refuses a %s case",
      async (status) => {
        const row = await seedCase(A, { status });
        expect(await resolveCase(U1, row.id, "applied", NOW)).toMatchObject({
          code: "already_resolved",
        });
        expect(await db.auditEvent.count()).toBe(0);
      },
    );

    it("a moderator cannot resolve", async () => {
      const row = await seedCase(A, { status: "UNCERTAIN" });
      viewAs(A, "MODERATOR");
      expect(await resolveCase(U1, row.id, "applied", NOW)).toMatchObject({
        code: "forbidden",
      });
      expect(
        (await db.moderationCase.findUniqueOrThrow({ where: { id: row.id } }))
          .status,
      ).toBe("UNCERTAIN");
    });
  });

  describe("addCorrection", () => {
    it("appends an audit event and leaves the case untouched", async () => {
      const row = await seedCase(A, {
        status: "FAILED",
        errorCode: "MEMBER_NOT_FOUND",
      });
      const before = await db.moderationCase.findUniqueOrThrow({
        where: { id: row.id },
      });

      expect(
        await addCorrection(U1, row.id, "  Wrong\nmember, see #ticket "),
      ).toEqual({ status: "ok" });
      expect(await addCorrection(U1, row.id, "second note")).toEqual({
        status: "ok",
      });

      expect(
        await db.moderationCase.findUniqueOrThrow({ where: { id: row.id } }),
      ).toEqual(before);
      const events = await db.auditEvent.findMany({
        orderBy: { createdAt: "asc" },
      });
      expect(events.map((e) => e.metadata)).toEqual([
        { note: "Wrong member, see #ticket", actionType: "WARN" },
        { note: "second note", actionType: "WARN" },
      ]);
      expect(events[0]).toMatchObject({
        action: "moderation.case.corrected",
        entityType: "moderation_case",
        entityId: row.id,
        correlationId: row.id,
        actorUserId: U1,
      });
      const detail = await loadCaseDetail(A, row.id, true);
      expect(detail.events.map((e) => e.note)).toEqual([
        "Wrong member, see #ticket",
        "second note",
      ]);
    });

    it("rejects empty or oversized notes and non-admins without writing", async () => {
      const row = await seedCase(A);
      for (const note of ["", "  ", "x".repeat(513)]) {
        expect(await addCorrection(U1, row.id, note)).toMatchObject({
          code: "invalid",
        });
      }
      viewAs(A, "MODERATOR");
      expect(await addCorrection(U1, row.id, "valid note")).toMatchObject({
        code: "forbidden",
      });
      expect(await db.auditEvent.count()).toBe(0);
    });
  });
});
