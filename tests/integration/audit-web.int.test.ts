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

// Point the web modules at the disposable test database and a controllable viewer.
const holder = vi.hoisted(() => ({
  db: null as unknown,
  community: null as unknown,
  guilds: [] as unknown[],
}));
vi.mock("@/server/db", () => ({ getDb: () => holder.db }));
vi.mock("@/server/communities", () => ({
  getActiveCommunity: async () => holder.community,
}));
vi.mock("@/server/discord/guilds", () => ({
  getEligibleGuilds: async () => ({ status: "ok", guilds: holder.guilds }),
}));

import { parseAuditParams } from "@/lib/audit-params";
import { getAuditPage } from "@/server/audit/context";
import { loadAuditPage } from "@/server/audit/queries";
import {
  deleteRule,
  resolveExecution,
  saveRule,
  setRuleEnabled,
} from "@/server/automations/mutations";
import { selectCommunity } from "@/server/communities/select";
import { saveEngagementSettings } from "@/server/engagement/mutations";

const NOW = new Date("2026-12-04T12:00:00.000Z");
const SECRET_TEXT = "TOP-SECRET-MESSAGE-TEXT";
const GUILD = "200000000000000001";
const CHANNEL = "100000000000000001";

describe.skipIf(!hasTestDatabase)("audit trail web side (PostgreSQL)", () => {
  let db: PrismaClient;
  let A = "";
  let B = "";
  let U1 = "";
  let U2 = "";

  const filters = (raw: Record<string, unknown> = {}) => parseAuditParams(raw);
  const viewAs = (communityId: string, role: string) => {
    holder.community = {
      id: communityId,
      discordGuildId: "g",
      name: "x",
      iconUrl: null,
      role,
      botConnected: true,
    };
  };
  const events = (communityId?: string) =>
    db.auditEvent.findMany({
      where: communityId ? { communityId } : {},
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    });
  const ruleInput = (over: Record<string, unknown> = {}) => ({
    name: "Busy day",
    enabled: true,
    trigger: { threshold: 100, window: "UTC_DAY", channelId: null },
    action: { channelId: CHANNEL, content: SECRET_TEXT },
    ...over,
  });
  const eventRow = (
    communityId: string,
    over: Partial<{
      createdAt: Date;
      action: string;
      actorType: "USER" | "BOT";
      entityType: string;
      entityId: string;
      metadata: Record<string, string | number | boolean | null>;
    }> = {},
  ) =>
    db.auditEvent.create({
      data: {
        communityId,
        actorType: "USER",
        actorUserId: U1,
        actorDiscordId: "d_u1",
        actorName: "u1",
        action: "xp.settings.updated",
        entityType: "community",
        entityId: communityId,
        createdAt: NOW,
        ...over,
      },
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
    const [a, b] = await Promise.all(
      ["A", "B"].map((name) =>
        db.community.create({
          data: { discordGuildId: `guild_${name}`, name },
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
    await db.discordChannel.create({
      data: {
        discordChannelId: CHANNEL,
        communityId: A,
        discordGuildId: "guild_A",
        name: "general",
        type: 0,
      },
    });
    viewAs(A, "OWNER");
  });

  describe("hooks write in the same transaction as the change", () => {
    it("a failing audit write rolls the change back (unknown actor)", async () => {
      const rule = await db.automationRule.create({
        data: {
          communityId: A,
          name: "Mine",
          triggerType: "MESSAGE_THRESHOLD",
          triggerConfig: { threshold: 5, window: "UTC_DAY", channelId: null },
          actionType: "SEND_CHANNEL_MESSAGE",
          actionConfig: { channelId: CHANNEL, content: "hi" },
        },
      });
      const ghost = "ghost_user";
      const input = {
        enabled: true,
        xpPerMessage: "15",
        cooldownSeconds: "30",
        dailyXpCap: "300",
      };
      expect(await saveEngagementSettings(ghost, input, NOW)).toMatchObject({
        code: "db_error",
      });
      expect(await setRuleEnabled(ghost, rule.id, false)).toMatchObject({
        code: "db_error",
      });
      expect(await deleteRule(ghost, rule.id)).toMatchObject({
        code: "db_error",
      });

      expect(await db.communityEngagementSettings.count()).toBe(0);
      expect(
        (await db.automationRule.findUnique({ where: { id: rule.id } }))
          ?.enabled,
      ).toBe(true);
      expect(await db.auditEvent.count()).toBe(0);
    });

    it("writes exactly one event per real change and none for rejected or no-op calls", async () => {
      // Real changes.
      await saveEngagementSettings(
        U1,
        {
          enabled: true,
          xpPerMessage: "15",
          cooldownSeconds: "30",
          dailyXpCap: "300",
        },
        NOW,
      );
      expect(await saveRule(U1, null, ruleInput())).toEqual({ status: "ok" });
      const rule = (await db.automationRule.findFirstOrThrow())!;
      await saveRule(U1, rule.id, ruleInput({ enabled: false }));
      await setRuleEnabled(U1, rule.id, true);
      await setRuleEnabled(U1, rule.id, false);
      const execution = await db.automationExecution.create({
        data: {
          ruleId: rule.id,
          communityId: A,
          idempotencyKey: `${rule.id}:2026-12-04`,
          windowStart: new Date("2026-12-04T00:00:00.000Z"),
          triggerCount: 10,
          discordChannelId: CHANNEL,
          status: "UNCERTAIN",
          attempts: 1,
        },
      });
      await resolveExecution(U1, execution.id, "sent", NOW);
      await deleteRule(U1, rule.id);
      const real = await events(A);
      expect(real.map((e) => e.action)).toEqual([
        "xp.settings.updated",
        "automation.rule.created",
        "automation.rule.updated",
        "automation.rule.enabled",
        "automation.rule.disabled",
        "automation.execution.resolved",
        "automation.rule.deleted",
      ]);
      for (const e of real) {
        expect(e).toMatchObject({
          actorType: "USER",
          actorUserId: U1,
          actorDiscordId: "d_u1",
          actorName: "u1",
        });
      }

      // Rejected / no-op calls add nothing.
      const before = await db.auditEvent.count();
      await saveRule(U1, null, ruleInput({ name: "  " })); // invalid
      await saveRule(U1, "missing", ruleInput()); // not found
      await setRuleEnabled(U1, "missing", true);
      await deleteRule(U1, rule.id); // already gone
      await resolveExecution(U1, "missing", "sent", NOW);
      viewAs(A, "MODERATOR");
      await saveRule(U1, null, ruleInput());
      await saveEngagementSettings(U1, { enabled: true }, NOW);
      viewAs(A, "OWNER");
      // Same settings again: nothing changed.
      await saveEngagementSettings(
        U1,
        {
          enabled: true,
          xpPerMessage: "15",
          cooldownSeconds: "30",
          dailyXpCap: "300",
        },
        NOW,
      );
      expect(await db.auditEvent.count()).toBe(before);
    });

    it("community.connected is written once with the connection, never on re-selection", async () => {
      holder.guilds = [
        {
          id: GUILD,
          name: "New guild",
          iconUrl: null,
          reason: "owner",
          inNexus: false,
          communityId: null,
          botConnected: false,
          alreadySelected: false,
        },
      ];
      const first = await selectCommunity(U1, GUILD);
      if (first.status !== "ok") throw new Error("expected ok");
      expect(await selectCommunity(U1, GUILD)).toEqual(first);
      expect(await events(first.communityId)).toEqual([
        expect.objectContaining({
          actorUserId: U1,
          action: "community.connected",
          entityType: "community",
          entityId: first.communityId,
          metadata: {
            guildId: GUILD,
            role: "OWNER",
            previousRole: null,
            communityCreated: true,
          },
        }),
      ]);

      // A second user joining is a new membership: one more event.
      holder.guilds = [
        { ...(holder.guilds[0] as object), reason: "administrator" },
      ];
      await selectCommunity(U2, GUILD);
      const all = await events(first.communityId);
      expect(all).toHaveLength(2);
      expect(all[1]).toMatchObject({
        actorUserId: U2,
        metadata: { role: "ADMIN", communityCreated: false },
      });
    });

    it("metadata stays allow-listed: no message text, no secret-like keys", async () => {
      await saveRule(U1, null, ruleInput());
      const rule = await db.automationRule.findFirstOrThrow();
      await saveRule(U1, rule.id, ruleInput({ name: "Renamed" }));
      await setRuleEnabled(U1, rule.id, false);
      await deleteRule(U1, rule.id);
      const rows = await events(A);
      expect(rows).toHaveLength(4);
      const text = JSON.stringify(rows);
      expect(text).not.toContain(SECRET_TEXT);
      for (const row of rows) {
        const meta = row.metadata as Record<string, unknown>;
        for (const [key, value] of Object.entries(meta)) {
          expect(key).not.toMatch(
            /token|secret|password|content|message|text/i,
          );
          expect(["string", "number", "boolean", "object"]).toContain(
            typeof value,
          );
          expect(typeof value === "object" ? value === null : true).toBe(true);
        }
      }
    });
  });

  describe("audit query", () => {
    it("never returns another community's events", async () => {
      await eventRow(A, { entityId: "a1" });
      await eventRow(B, { entityId: "b1" });
      await eventRow(B, { entityId: "a1" }); // same entity id, other tenant
      const page = await loadAuditPage(A, filters());
      expect(page.rows.map((r) => r.entityId)).toEqual(["a1"]);
      const byEntity = await loadAuditPage(A, filters({ entity: "community" }));
      expect(byEntity.rows).toHaveLength(1);
      const other = await loadAuditPage(B, filters());
      expect(other.rows).toHaveLength(2);
    });

    it("getAuditPage: roles, and only the session's community", async () => {
      await eventRow(A, { entityId: "a1" });
      await eventRow(B, { entityId: "b1" });
      for (const role of ["OWNER", "ADMIN", "MODERATOR"]) {
        viewAs(A, role);
        const out = await getAuditPage(U1, filters());
        expect(out).toMatchObject({ status: "ok" });
        if (out?.status === "ok") {
          expect(out.rows.map((r) => r.entityId)).toEqual(["a1"]);
        }
      }
      viewAs(A, "MEMBER");
      expect(await getAuditPage(U1, filters())).toMatchObject({
        status: "denied",
      });
      holder.community = null;
      expect(await getAuditPage(U1, filters())).toBeNull();
    });

    it("paginates 25 per page, newest first, ties broken by id, without overlap", async () => {
      await db.auditEvent.createMany({
        data: Array.from({ length: 60 }, (_, i) => ({
          id: `ev_${String(i).padStart(3, "0")}`,
          communityId: A,
          actorType: "BOT" as const,
          action: "moderation.case.succeeded",
          entityType: "moderation_case",
          entityId: `case_${i}`,
          // Three events share each second: order within it is by id desc.
          createdAt: new Date(NOW.getTime() + Math.floor(i / 3) * 1000),
        })),
      });
      const p1 = await loadAuditPage(A, filters());
      const p2 = await loadAuditPage(A, filters({ page: "2" }));
      const p3 = await loadAuditPage(A, filters({ page: "3" }));
      const p4 = await loadAuditPage(A, filters({ page: "4" }));
      expect([
        p1.rows.length,
        p2.rows.length,
        p3.rows.length,
        p4.rows.length,
      ]).toEqual([25, 25, 10, 0]);
      expect([p1.hasNextPage, p2.hasNextPage, p3.hasNextPage]).toEqual([
        true,
        true,
        false,
      ]);
      const ids = [...p1.rows, ...p2.rows, ...p3.rows].map((r) => r.id);
      expect(new Set(ids).size).toBe(60);
      expect(ids).toEqual(
        Array.from(
          { length: 60 },
          (_, i) => `ev_${String(59 - i).padStart(3, "0")}`,
        ),
      );
    });

    it("filters by action, actor type, entity type and inclusive UTC days", async () => {
      await eventRow(A, {
        action: "xp.settings.updated",
        createdAt: new Date("2026-12-01T00:00:00.000Z"),
      });
      await eventRow(A, {
        action: "automation.rule.created",
        entityType: "automation_rule",
        entityId: "r1",
        createdAt: new Date("2026-12-02T23:59:59.999Z"),
      });
      await eventRow(A, {
        action: "moderation.case.failed",
        actorType: "BOT",
        entityType: "moderation_case",
        entityId: "c1",
        createdAt: new Date("2026-12-03T00:00:00.000Z"),
      });
      const ids = async (raw: Record<string, unknown>) =>
        (await loadAuditPage(A, filters(raw))).rows.map((r) => r.entityId);

      expect(await ids({ action: "automation.rule.created" })).toEqual(["r1"]);
      expect(await ids({ actor: "BOT" })).toEqual(["c1"]);
      expect(await ids({ actor: "USER" })).toEqual(["r1", A]);
      expect(await ids({ entity: "moderation_case" })).toEqual(["c1"]);
      // Day bounds: 12-01 starts at 00:00:00.000Z, 12-02 ends at 23:59:59.999Z.
      expect(await ids({ from: "2026-12-02", to: "2026-12-02" })).toEqual([
        "r1",
      ]);
      expect(await ids({ from: "2026-12-01", to: "2026-12-02" })).toEqual([
        "r1",
        A,
      ]);
      expect(await ids({ from: "2026-12-03" })).toEqual(["c1"]);
      expect(await ids({ to: "2026-12-01" })).toEqual([A]);
      expect(await ids({ actor: "USER", entity: "moderation_case" })).toEqual(
        [],
      );
    });

    it("normalizes stored metadata to scalar text", async () => {
      await eventRow(A, {
        metadata: { name: "Busy", threshold: 100, enabled: true, none: null },
      });
      const [row] = (await loadAuditPage(A, filters())).rows;
      expect(row!.metadata).toEqual([
        { key: "enabled", value: "true" },
        { key: "name", value: "Busy" },
        { key: "none", value: "none" },
        { key: "threshold", value: "100" },
      ]);
    });
  });

  describe("append-only", () => {
    it("rejects UPDATE and DELETE, so history cannot be rewritten", async () => {
      const row = await eventRow(A);
      await expect(
        db.$executeRawUnsafe(
          `UPDATE "audit_events" SET "action" = 'x' WHERE "id" = '${row.id}'`,
        ),
      ).rejects.toThrow();
      await expect(
        db.$executeRawUnsafe(
          `DELETE FROM "audit_events" WHERE "id" = '${row.id}'`,
        ),
      ).rejects.toThrow();
      await expect(
        db.auditEvent.update({ where: { id: row.id }, data: { action: "x" } }),
      ).rejects.toThrow();
      await expect(db.auditEvent.deleteMany({})).rejects.toThrow();
      expect(
        await db.auditEvent.findUnique({ where: { id: row.id } }),
      ).toMatchObject({
        action: "xp.settings.updated",
      });
    });
  });
});
