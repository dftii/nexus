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

import { MAX_RULES_PER_COMMUNITY, executionKey } from "@/lib/automations";
import {
  deleteRule,
  resolveExecution,
  saveRule,
  setRuleEnabled,
} from "@/server/automations/mutations";
import {
  EXECUTION_HISTORY_LIMIT,
  loadOverview,
  loadRuleForm,
} from "@/server/automations/queries";

const NOW = new Date("2026-10-31T12:00:00.000Z");
const TODAY = new Date("2026-10-31T00:00:00.000Z");
const YESTERDAY = new Date("2026-10-30T00:00:00.000Z");

describe.skipIf(!hasTestDatabase)("automations web side (PostgreSQL)", () => {
  let db: PrismaClient;
  let A = "";
  let B = "";
  let U1 = ""; // owner of A
  let U2 = ""; // member of A, owner of B
  let seq = 0;

  const chId = (n: number) => `10000000000000${String(n).padStart(4, "0")}`;
  const GENERAL = chId(1);
  const NEWS = chId(2);
  const VOICE = chId(3);
  const DELETED = chId(4);
  const OTHER = chId(5); // belongs to B

  const input = (over: Record<string, unknown> = {}) => ({
    name: "Busy day",
    enabled: true,
    trigger: { threshold: 100, window: "UTC_DAY", channelId: null },
    action: { channelId: GENERAL, content: "We hit 100 messages!" },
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

  async function ruleRow(communityId: string, name: string) {
    return db.automationRule.create({
      data: {
        communityId,
        name,
        triggerType: "MESSAGE_THRESHOLD",
        triggerConfig: { threshold: 5, window: "UTC_DAY", channelId: null },
        actionType: "SEND_CHANNEL_MESSAGE",
        actionConfig: { channelId: GENERAL, content: "hi" },
      },
    });
  }

  async function executionRow(
    rule: { id: string; communityId: string },
    windowStart: Date,
    over: Record<string, unknown> = {},
  ) {
    return db.automationExecution.create({
      data: {
        ruleId: rule.id,
        communityId: rule.communityId,
        idempotencyKey: executionKey(rule.id, windowStart),
        windowStart,
        triggerCount: 10,
        discordChannelId: GENERAL,
        status: "UNCERTAIN",
        attempts: 1,
        createdAt: new Date(NOW.getTime() - ++seq * 1000),
        ...over,
      },
    });
  }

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
          data: {
            discordGuildId: `guild_${name}`,
            name,
            botConnectedAt: TODAY,
          },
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
    await db.discordChannel.createMany({
      data: [
        {
          discordChannelId: GENERAL,
          communityId: A,
          discordGuildId: "guild_A",
          name: "general",
          type: 0,
          botCanSend: true,
        },
        {
          discordChannelId: NEWS,
          communityId: A,
          discordGuildId: "guild_A",
          name: "news",
          type: 5,
        },
        {
          discordChannelId: VOICE,
          communityId: A,
          discordGuildId: "guild_A",
          name: "lounge",
          type: 2,
        },
        {
          discordChannelId: DELETED,
          communityId: A,
          discordGuildId: "guild_A",
          name: "old",
          type: 0,
          deletedAt: NOW,
        },
        {
          discordChannelId: OTHER,
          communityId: B,
          discordGuildId: "guild_B",
          name: "other",
          type: 0,
        },
      ],
    });
    viewAs(A, "OWNER");
  });

  describe("saveRule", () => {
    it("stores the rule in the active community with validated JSON", async () => {
      expect(await saveRule(U1, null, input())).toEqual({ status: "ok" });
      const rows = await db.automationRule.findMany();
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        communityId: A,
        createdById: U1,
        name: "Busy day",
        enabled: true,
        triggerType: "MESSAGE_THRESHOLD",
        triggerConfig: { threshold: 100, window: "UTC_DAY", channelId: null },
        actionType: "SEND_CHANNEL_MESSAGE",
        actionConfig: { channelId: GENERAL, content: "We hit 100 messages!" },
      });
      const events = await db.auditEvent.findMany();
      expect(events).toHaveLength(1);
      expect(events[0]).toMatchObject({
        communityId: A,
        actorUserId: U1,
        action: "automation.rule.created",
        entityId: rows[0]!.id,
      });
      expect(JSON.stringify(events[0]!.metadata)).not.toContain("We hit 100");
    });

    it("rejects unknown, deleted, foreign and non-sendable channels", async () => {
      for (const [channelId, code] of [
        [chId(99), "channel_unknown"],
        [DELETED, "channel_unknown"],
        [OTHER, "channel_unknown"],
        [VOICE, "channel_not_sendable"],
      ] as const) {
        expect(
          await saveRule(
            U1,
            null,
            input({ action: { channelId, content: "x" } }),
          ),
        ).toMatchObject({ status: "error", code });
      }
      for (const channelId of [chId(99), DELETED, OTHER]) {
        expect(
          await saveRule(
            U1,
            null,
            input({ trigger: { threshold: 3, window: "UTC_DAY", channelId } }),
          ),
        ).toMatchObject({ code: "channel_unknown" });
      }
      expect(await db.automationRule.count()).toBe(0);
    });

    it("accepts a voice channel as the trigger filter and an announcement target", async () => {
      expect(
        await saveRule(
          U1,
          null,
          input({
            trigger: { threshold: 3, window: "UTC_DAY", channelId: VOICE },
            action: { channelId: NEWS, content: "x" },
          }),
        ),
      ).toEqual({ status: "ok" });
    });

    it("enforces the unique name, including two simultaneous submits", async () => {
      const [x, y] = await Promise.all([
        saveRule(U1, null, input()),
        saveRule(U1, null, input()),
      ]);
      expect([x.status, y.status].sort()).toEqual(["error", "ok"]);
      const failed = x.status === "error" ? x : y;
      expect(failed).toMatchObject({ code: "duplicate_name" });
      expect(await db.automationRule.count()).toBe(1);
      // The loser's audit event rolled back with its rule.
      expect(await db.auditEvent.count()).toBe(1);

      // The same name is fine in another community.
      viewAs(B, "OWNER");
      expect(
        await saveRule(
          U2,
          null,
          input({ action: { channelId: OTHER, content: "x" } }),
        ),
      ).toEqual({ status: "ok" });
    });

    it("stops at the per-community limit", async () => {
      for (let i = 0; i < MAX_RULES_PER_COMMUNITY; i++) {
        await ruleRow(A, `Rule ${i}`);
      }
      await ruleRow(B, "Other community rule");
      expect(await saveRule(U1, null, input())).toEqual({
        status: "error",
        code: "limit_reached",
      });
      expect(await db.automationRule.count({ where: { communityId: A } })).toBe(
        MAX_RULES_PER_COMMUNITY,
      );
    });

    it("updates only a rule of the active community", async () => {
      const mine = await ruleRow(A, "Mine");
      const theirs = await ruleRow(B, "Theirs");
      expect(
        await saveRule(U1, mine.id, input({ name: "Renamed", enabled: false })),
      ).toEqual({ status: "ok" });
      expect(
        await db.automationRule.findUnique({ where: { id: mine.id } }),
      ).toMatchObject({ name: "Renamed", enabled: false });

      expect(
        await saveRule(U1, theirs.id, input({ name: "Hijacked" })),
      ).toEqual({
        status: "error",
        code: "not_found",
      });
      expect(
        (await db.automationRule.findUnique({ where: { id: theirs.id } }))
          ?.name,
      ).toBe("Theirs");
    });

    it("cannot rename onto another rule's name", async () => {
      await ruleRow(A, "One");
      const two = await ruleRow(A, "Two");
      expect(await saveRule(U1, two.id, input({ name: "One" }))).toMatchObject({
        code: "duplicate_name",
      });
    });
  });

  describe("roles", () => {
    it.each(["MODERATOR", "MEMBER"])("a %s changes nothing", async (role) => {
      const rule = await ruleRow(A, "Mine");
      const ex = await executionRow(rule, TODAY);
      viewAs(A, role);
      const results = [
        await saveRule(U2, null, input({ name: "New" })),
        await saveRule(U2, rule.id, input({ name: "Edit" })),
        await setRuleEnabled(U2, rule.id, false),
        await deleteRule(U2, rule.id),
        await resolveExecution(U2, ex.id, "sent", NOW),
      ];
      for (const r of results) expect(r).toMatchObject({ code: "forbidden" });
      expect(await db.automationRule.findMany()).toHaveLength(1);
      expect(
        await db.automationRule.findUnique({ where: { id: rule.id } }),
      ).toMatchObject({ name: "Mine", enabled: true });
      expect(
        (await db.automationExecution.findUnique({ where: { id: ex.id } }))
          ?.status,
      ).toBe("UNCERTAIN");
    });
  });

  describe("toggle and delete", () => {
    it("pauses/resumes and deletes with cascade, never across communities", async () => {
      const mine = await ruleRow(A, "Mine");
      const theirs = await ruleRow(B, "Theirs");
      await executionRow(mine, TODAY);
      await executionRow(theirs, TODAY);

      expect(await setRuleEnabled(U1, mine.id, false)).toEqual({
        status: "ok",
      });
      expect(
        (await db.automationRule.findUnique({ where: { id: mine.id } }))
          ?.enabled,
      ).toBe(false);
      expect(await setRuleEnabled(U1, theirs.id, false)).toMatchObject({
        code: "not_found",
      });
      expect(
        (await db.automationRule.findUnique({ where: { id: theirs.id } }))
          ?.enabled,
      ).toBe(true);

      expect(await deleteRule(U1, theirs.id)).toMatchObject({
        code: "not_found",
      });
      expect(await db.automationRule.count()).toBe(2);

      expect(await deleteRule(U1, mine.id)).toEqual({ status: "ok" });
      expect(await db.automationRule.count()).toBe(1);
      const left = await db.automationExecution.findMany();
      expect(left.map((e) => e.ruleId)).toEqual([theirs.id]);
      const events = await db.auditEvent.findMany({
        orderBy: { createdAt: "asc" },
      });
      expect(events.map((e) => [e.action, e.entityId, e.communityId])).toEqual([
        ["automation.rule.disabled", mine.id, A],
        ["automation.rule.deleted", mine.id, A],
      ]);
    });
  });

  describe("resolveExecution", () => {
    it("'sent' -> SUCCEEDED with who and when", async () => {
      const rule = await ruleRow(A, "Mine");
      const ex = await executionRow(rule, TODAY);
      expect(await resolveExecution(U1, ex.id, "sent", NOW)).toEqual({
        status: "ok",
      });
      expect(
        await db.automationExecution.findUnique({ where: { id: ex.id } }),
      ).toMatchObject({
        status: "SUCCEEDED",
        resolvedAt: NOW,
        resolvedById: U1,
      });
      expect(await db.auditEvent.findMany()).toEqual([
        expect.objectContaining({
          communityId: A,
          actorUserId: U1,
          action: "automation.execution.resolved",
          entityType: "automation_execution",
          entityId: ex.id,
          metadata: { choice: "sent", outcome: "marked_sent", ruleId: rule.id },
        }),
      ]);
    });

    it("'retry' -> FAILED retryable on the same day, only reviewed on a past day", async () => {
      const rule = await ruleRow(A, "Mine");
      const today = await executionRow(rule, TODAY);
      const old = await executionRow(rule, YESTERDAY);
      await resolveExecution(U1, today.id, "retry", NOW);
      await resolveExecution(U1, old.id, "retry", NOW);
      expect(
        await db.automationExecution.findUnique({ where: { id: today.id } }),
      ).toMatchObject({ status: "FAILED", retryable: true, resolvedById: U1 });
      expect(
        await db.automationExecution.findUnique({ where: { id: old.id } }),
      ).toMatchObject({
        status: "UNCERTAIN",
        retryable: false,
        resolvedAt: NOW,
        resolvedById: U1,
      });
    });

    it("refuses a retry with no attempts left, and a second decision", async () => {
      const rule = await ruleRow(A, "Mine");
      const spent = await executionRow(rule, TODAY, { attempts: 3 });
      expect(await resolveExecution(U1, spent.id, "retry", NOW)).toMatchObject({
        code: "cannot_retry",
      });
      expect(await resolveExecution(U1, spent.id, "sent", NOW)).toEqual({
        status: "ok",
      });
      expect(await resolveExecution(U1, spent.id, "sent", NOW)).toMatchObject({
        code: "already_resolved",
      });
    });

    it("two simultaneous decisions: exactly one wins", async () => {
      const rule = await ruleRow(A, "Mine");
      const ex = await executionRow(rule, TODAY);
      const results = await Promise.all([
        resolveExecution(U1, ex.id, "sent", NOW),
        resolveExecution(U1, ex.id, "retry", NOW),
      ]);
      expect(results.filter((r) => r.status === "ok")).toHaveLength(1);
      expect(await db.auditEvent.count()).toBe(1);
    });

    it("never touches another community's execution or a non-UNCERTAIN one", async () => {
      const theirs = await ruleRow(B, "Theirs");
      const foreign = await executionRow(theirs, TODAY);
      expect(await resolveExecution(U1, foreign.id, "sent", NOW)).toMatchObject(
        {
          code: "not_found",
        },
      );
      const rule = await ruleRow(A, "Mine");
      const done = await executionRow(rule, TODAY, { status: "SUCCEEDED" });
      expect(await resolveExecution(U1, done.id, "retry", NOW)).toMatchObject({
        code: "already_resolved",
      });
      expect(
        (await db.automationExecution.findUnique({ where: { id: foreign.id } }))
          ?.status,
      ).toBe("UNCERTAIN");
    });
  });

  describe("loaders", () => {
    it("returns only the community's rules, channels and executions", async () => {
      const mine = await ruleRow(A, "Mine");
      const theirs = await ruleRow(B, "Theirs");
      await executionRow(mine, TODAY, {
        status: "FAILED",
        errorCode: "RATE_LIMITED",
      });
      await executionRow(theirs, TODAY);

      const overview = await loadOverview(A);
      expect(overview.rules.map((r) => r.name)).toEqual(["Mine"]);
      expect(overview.rules[0]!.config?.action.channelId).toBe(GENERAL);
      expect(overview.rules[0]!.lastExecution).toMatchObject({
        status: "FAILED",
        errorCode: "RATE_LIMITED",
      });
      expect(overview.executions.map((e) => e.ruleName)).toEqual(["Mine"]);
      expect(overview.channels.map((c) => c.name).sort()).toEqual([
        "general",
        "lounge",
        "news",
        "old",
      ]);
      expect(overview.channels.find((c) => c.id === DELETED)?.deleted).toBe(
        true,
      );
      expect(overview.channels.find((c) => c.id === GENERAL)?.botCanSend).toBe(
        true,
      );
      expect(
        overview.channels.find((c) => c.id === NEWS)?.botCanSend,
      ).toBeNull();
    });

    it("picks each rule's latest execution and caps the history at 50, newest first", async () => {
      const r1 = await ruleRow(A, "R1");
      const r2 = await ruleRow(A, "R2");
      // 60 executions for r1, one per day; the newest has the smallest `seq`.
      for (let d = 0; d < 60; d++) {
        const day = new Date(TODAY.getTime() - d * 86_400_000);
        await executionRow(r1, day, { status: "SUCCEEDED" });
      }
      await executionRow(r2, TODAY, { status: "PENDING" });

      const overview = await loadOverview(A);
      expect(overview.executions).toHaveLength(EXECUTION_HISTORY_LIMIT);
      const times = overview.executions.map((e) => e.createdAt.getTime());
      expect([...times].sort((a, b) => b - a)).toEqual(times);
      const last1 = overview.rules.find((r) => r.name === "R1")!.lastExecution!;
      expect(last1.windowStart).toEqual(TODAY);
      expect(
        overview.rules.find((r) => r.name === "R2")!.lastExecution,
      ).toMatchObject({
        status: "PENDING",
      });
    });

    it("marks stored JSON that no longer validates", async () => {
      await db.automationRule.create({
        data: {
          communityId: A,
          name: "Broken",
          triggerType: "MESSAGE_THRESHOLD",
          triggerConfig: { threshold: "lots" },
          actionType: "SEND_CHANNEL_MESSAGE",
          actionConfig: {},
        },
      });
      expect((await loadOverview(A)).rules[0]!.config).toBeNull();
    });

    it("loadRuleForm never returns another community's rule and hides deleted channels", async () => {
      const mine = await ruleRow(A, "Mine");
      const theirs = await ruleRow(B, "Theirs");
      expect((await loadRuleForm(A, mine.id)).rule?.name).toBe("Mine");
      expect((await loadRuleForm(A, theirs.id)).rule).toBeNull();
      expect((await loadRuleForm(A, "no-such-id")).rule).toBeNull();
      const form = await loadRuleForm(A, null);
      expect(form.channels.map((c) => c.id)).not.toContain(DELETED);
      expect(form.channels.map((c) => c.id)).not.toContain(OTHER);
    });
  });
});
