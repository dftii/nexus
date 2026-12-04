import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  createFakeAutomationsDb,
  type FakeAutomationsDb,
} from "./fake-automations-db";

const holder = vi.hoisted(() => ({
  fake: undefined as unknown,
  community: undefined as unknown,
}));
vi.mock("@/server/db", () => ({
  getDb: () => (holder.fake as FakeAutomationsDb).db,
}));
vi.mock("@/server/communities", () => ({
  getActiveCommunity: async () => holder.community,
}));

import { MAX_RULES_PER_COMMUNITY } from "@/lib/automations";
import {
  deleteRule,
  resolveExecution,
  saveRule,
  setRuleEnabled,
} from "@/server/automations/mutations";

const NOW = new Date("2026-10-31T12:00:00.000Z");
const TODAY = new Date("2026-10-31T00:00:00.000Z");
const YESTERDAY = new Date("2026-10-30T00:00:00.000Z");
const C_GENERAL = "100000000000000001";
const C_NEWS = "100000000000000002";
const C_VOICE = "100000000000000003";
const C_DELETED = "100000000000000004";
const C_OTHER = "200000000000000001";

let fake: FakeAutomationsDb;

const input = (over: Record<string, unknown> = {}) => ({
  name: "Busy day",
  enabled: true,
  trigger: { threshold: 100, window: "UTC_DAY", channelId: null },
  action: { channelId: C_GENERAL, content: "We hit 100 messages!" },
  ...over,
});

function setRole(role: string) {
  holder.community = {
    id: "com_A",
    discordGuildId: "111111111111111111",
    name: "A",
    iconUrl: null,
    role,
    botConnected: true,
  };
}

beforeEach(() => {
  fake = createFakeAutomationsDb();
  holder.fake = fake;
  setRole("OWNER");
  fake.channels.push(
    {
      discordChannelId: C_GENERAL,
      communityId: "com_A",
      type: 0,
      deletedAt: null,
    },
    {
      discordChannelId: C_NEWS,
      communityId: "com_A",
      type: 5,
      deletedAt: null,
    },
    {
      discordChannelId: C_VOICE,
      communityId: "com_A",
      type: 2,
      deletedAt: null,
    },
    {
      discordChannelId: C_DELETED,
      communityId: "com_A",
      type: 0,
      deletedAt: NOW,
    },
    {
      discordChannelId: C_OTHER,
      communityId: "com_B",
      type: 0,
      deletedAt: null,
    },
  );
});

const rule = (id: string, communityId: string, name = id) => {
  fake.rules.push({ id, communityId, name, enabled: true });
};
const uncertain = (over: Record<string, unknown> = {}) => {
  fake.executions.push({
    id: "ex_1",
    communityId: "com_A",
    ruleId: "r1",
    status: "UNCERTAIN",
    windowStart: TODAY,
    attempts: 1,
    retryable: false,
    resolvedAt: null,
    resolvedById: null,
    ...over,
  });
};

describe("authorization", () => {
  it.each(["MODERATOR", "MEMBER"])(
    "%s is forbidden everywhere",
    async (role) => {
      setRole(role);
      rule("r1", "com_A");
      uncertain();
      const results = await Promise.all([
        saveRule("u1", null, input()),
        saveRule("u1", "r1", input()),
        setRuleEnabled("u1", "r1", false),
        deleteRule("u1", "r1"),
        resolveExecution("u1", "ex_1", "sent", NOW),
      ]);
      for (const r of results)
        expect(r).toEqual({ status: "error", code: "forbidden" });
      expect(fake.rules).toHaveLength(1);
      expect(fake.rules[0]!.enabled).toBe(true);
      expect(fake.executions[0]!.status).toBe("UNCERTAIN");
      expect(fake.auditEvents).toHaveLength(0);
    },
  );

  it.each(["OWNER", "ADMIN"])("%s may create", async (role) => {
    setRole(role);
    expect(await saveRule("u1", null, input())).toEqual({ status: "ok" });
  });

  it("without a community nothing happens", async () => {
    holder.community = null;
    expect(await saveRule("u1", null, input())).toEqual({
      status: "error",
      code: "no_community",
    });
    expect(fake.rules).toHaveLength(0);
  });
});

describe("saveRule: create", () => {
  it("stores validated configs scoped to the active community and the user", async () => {
    const result = await saveRule(
      "u1",
      null,
      // A community id smuggled into the input is ignored (schema strips it).
      { ...input({ name: "  Busy day  " }), communityId: "com_B" },
    );
    expect(result).toEqual({ status: "ok" });
    expect(fake.rules).toHaveLength(1);
    expect(fake.rules[0]).toMatchObject({
      communityId: "com_A",
      createdById: "u1",
      name: "Busy day",
      enabled: true,
      triggerType: "MESSAGE_THRESHOLD",
      triggerConfig: { threshold: 100, window: "UTC_DAY", channelId: null },
      actionType: "SEND_CHANNEL_MESSAGE",
      actionConfig: { channelId: C_GENERAL, content: "We hit 100 messages!" },
    });
  });

  it("writes one audit event with allow-listed metadata and never the message text", async () => {
    await saveRule("u1", null, input());
    expect(fake.auditEvents).toHaveLength(1);
    expect(fake.auditEvents[0]).toMatchObject({
      communityId: "com_A",
      actorType: "USER",
      actorUserId: "u1",
      actorDiscordId: "discord_u1",
      action: "automation.rule.created",
      entityType: "automation_rule",
      entityId: fake.rules[0]!.id,
      metadata: {
        name: "Busy day",
        enabled: true,
        threshold: 100,
        triggerChannelId: null,
        actionChannelId: C_GENERAL,
      },
    });
    expect(JSON.stringify(fake.auditEvents)).not.toContain("We hit 100");
  });

  it("rolls the rule back when its audit event cannot be written", async () => {
    (
      fake.db as { auditEvent: { create: () => Promise<never> } }
    ).auditEvent.create = async () => {
      throw new Error("audit down");
    };
    expect(await saveRule("u1", null, input())).toEqual({
      status: "error",
      code: "db_error",
    });
    expect(fake.rules).toHaveLength(0);
  });

  it("accepts a trigger channel filter and an announcement channel target", async () => {
    const result = await saveRule(
      "u1",
      null,
      input({
        trigger: { threshold: "5", window: "UTC_DAY", channelId: C_VOICE },
        action: { channelId: C_NEWS, content: "hi" },
      }),
    );
    expect(result).toEqual({ status: "ok" });
    expect(fake.rules[0]!.triggerConfig).toMatchObject({
      threshold: 5,
      channelId: C_VOICE,
    });
  });

  it("returns field errors for invalid input and writes nothing", async () => {
    const result = await saveRule(
      "u1",
      null,
      input({
        name: "  ",
        trigger: { threshold: "0", window: "UTC_DAY", channelId: null },
        action: { channelId: "", content: "" },
      }),
    );
    expect(result).toMatchObject({ status: "error", code: "invalid" });
    const fields = (result as { fieldErrors: Record<string, string> })
      .fieldErrors;
    expect(Object.keys(fields).sort()).toEqual([
      "action.channelId",
      "action.content",
      "name",
      "trigger.threshold",
    ]);
    expect(fake.rules).toHaveLength(0);
    expect(fake.auditEvents).toHaveLength(0);
  });

  it("rejects non-object input", async () => {
    expect(await saveRule("u1", null, "nope")).toMatchObject({
      code: "invalid",
    });
    expect(await saveRule("u1", null, null)).toMatchObject({ code: "invalid" });
  });

  it.each([
    ["unknown", "300000000000000009"],
    ["another community's", C_OTHER],
    ["deleted", C_DELETED],
  ])("rejects a %s action channel", async (_label, channelId) => {
    const result = await saveRule(
      "u1",
      null,
      input({ action: { channelId, content: "x" } }),
    );
    expect(result).toEqual({
      status: "error",
      code: "channel_unknown",
      fieldErrors: { "action.channelId": expect.any(String) },
    });
    expect(fake.rules).toHaveLength(0);
    expect(fake.auditEvents).toHaveLength(0);
  });

  it("rejects a channel that cannot receive text messages", async () => {
    const result = await saveRule(
      "u1",
      null,
      input({ action: { channelId: C_VOICE, content: "x" } }),
    );
    expect(result).toMatchObject({
      code: "channel_not_sendable",
      fieldErrors: { "action.channelId": expect.any(String) },
    });
  });

  it.each([C_OTHER, C_DELETED, "300000000000000009"])(
    "rejects trigger channel %s that is not a live channel of this community",
    async (channelId) => {
      const result = await saveRule(
        "u1",
        null,
        input({
          trigger: { threshold: 10, window: "UTC_DAY", channelId },
        }),
      );
      expect(result).toMatchObject({
        code: "channel_unknown",
        fieldErrors: { "trigger.channelId": expect.any(String) },
      });
      expect(fake.rules).toHaveLength(0);
    },
  );

  it("turns a duplicate name (or a double submit) into duplicate_name", async () => {
    expect(await saveRule("u1", null, input())).toEqual({ status: "ok" });
    expect(await saveRule("u1", null, input())).toEqual({
      status: "error",
      code: "duplicate_name",
      fieldErrors: { name: expect.any(String) },
    });
    expect(fake.rules).toHaveLength(1);
    expect(fake.auditEvents).toHaveLength(1);
  });

  it("allows the same name in another community", async () => {
    rule("rB", "com_B", "Busy day");
    expect(await saveRule("u1", null, input())).toEqual({ status: "ok" });
  });

  it("stops at the per-community limit, counting only this community", async () => {
    for (let i = 0; i < MAX_RULES_PER_COMMUNITY - 1; i++)
      rule(`r${i}`, "com_A");
    for (let i = 0; i < 5; i++) rule(`b${i}`, "com_B");
    expect(await saveRule("u1", null, input())).toEqual({ status: "ok" });
    expect(await saveRule("u1", null, input({ name: "One too many" }))).toEqual(
      { status: "error", code: "limit_reached" },
    );
    expect(fake.rules.filter((r) => r.communityId === "com_A")).toHaveLength(
      MAX_RULES_PER_COMMUNITY,
    );
    expect(fake.auditEvents).toHaveLength(1);
  });

  it("hides database internals", async () => {
    fake.failNext();
    const result = await saveRule("u1", null, input());
    expect(result).toEqual({ status: "error", code: "db_error" });
    expect(JSON.stringify(result)).not.toMatch(/postgres|secret/);
  });
});

describe("saveRule: update", () => {
  it("updates a rule of the active community", async () => {
    rule("r1", "com_A", "Old");
    const result = await saveRule(
      "u1",
      "r1",
      input({ name: "New", enabled: false }),
    );
    expect(result).toEqual({ status: "ok" });
    expect(fake.rules[0]).toMatchObject({ name: "New", enabled: false });
    expect(fake.rules[0]!.createdById).toBeUndefined();
    expect(fake.auditEvents).toEqual([
      expect.objectContaining({
        action: "automation.rule.updated",
        entityId: "r1",
        metadata: expect.objectContaining({ name: "New", enabled: false }),
      }),
    ]);
  });

  it("treats another community's rule id as not found and leaves it untouched", async () => {
    rule("rB", "com_B", "Theirs");
    const result = await saveRule("u1", "rB", input({ name: "Hijacked" }));
    expect(result).toEqual({ status: "error", code: "not_found" });
    expect(fake.rules[0]!.name).toBe("Theirs");
    expect(fake.auditEvents).toHaveLength(0);
  });

  it("cannot rename onto another rule of the same community", async () => {
    rule("r1", "com_A", "One");
    rule("r2", "com_A", "Two");
    expect(await saveRule("u1", "r2", input({ name: "One" }))).toMatchObject({
      code: "duplicate_name",
    });
    expect(fake.rules[1]!.name).toBe("Two");
    expect(fake.auditEvents).toHaveLength(0);
  });

  it("can keep its own name", async () => {
    rule("r1", "com_A", "Busy day");
    expect(await saveRule("u1", "r1", input())).toEqual({ status: "ok" });
  });

  it("validates channels on update too", async () => {
    rule("r1", "com_A");
    expect(
      await saveRule(
        "u1",
        "r1",
        input({ action: { channelId: C_OTHER, content: "x" } }),
      ),
    ).toMatchObject({ code: "channel_unknown" });
  });
});

describe("setRuleEnabled / deleteRule", () => {
  it("pauses and resumes only the active community's rule", async () => {
    rule("r1", "com_A");
    rule("rB", "com_B");
    expect(await setRuleEnabled("u1", "r1", false)).toEqual({ status: "ok" });
    expect(fake.rules[0]!.enabled).toBe(false);
    expect(await setRuleEnabled("u1", "r1", true)).toEqual({ status: "ok" });
    expect(fake.rules[0]!.enabled).toBe(true);
    expect(
      fake.auditEvents.map((e) => [e.action, e.entityId, e.metadata]),
    ).toEqual([
      ["automation.rule.disabled", "r1", { name: "r1", enabled: false }],
      ["automation.rule.enabled", "r1", { name: "r1", enabled: true }],
    ]);

    expect(await setRuleEnabled("u1", "rB", false)).toEqual({
      status: "error",
      code: "not_found",
    });
    expect(fake.rules[1]!.enabled).toBe(true);
    expect(fake.auditEvents).toHaveLength(2); // none for the rejected call
  });

  it("deletes the rule (and its executions) but never another community's", async () => {
    rule("r1", "com_A");
    rule("rB", "com_B");
    uncertain();
    expect(await deleteRule("u1", "rB")).toEqual({
      status: "error",
      code: "not_found",
    });
    expect(fake.rules).toHaveLength(2);

    expect(await deleteRule("u1", "r1")).toEqual({ status: "ok" });
    expect(fake.rules.map((r) => r.id)).toEqual(["rB"]);
    expect(fake.executions).toHaveLength(0);
    expect(await deleteRule("u1", "r1")).toMatchObject({ code: "not_found" });
    expect(fake.auditEvents).toEqual([
      expect.objectContaining({
        communityId: "com_A",
        action: "automation.rule.deleted",
        entityType: "automation_rule",
        entityId: "r1",
        metadata: { name: "r1", enabled: true },
      }),
    ]);
  });

  it("reports a database failure safely", async () => {
    rule("r1", "com_A");
    fake.failNext();
    expect(await deleteRule("u1", "r1")).toEqual({
      status: "error",
      code: "db_error",
    });
    expect(fake.rules).toHaveLength(1);
    expect(fake.auditEvents).toHaveLength(0);
  });
});

describe("resolveExecution", () => {
  it("'sent' marks it SUCCEEDED with who and when", async () => {
    uncertain();
    expect(await resolveExecution("u1", "ex_1", "sent", NOW)).toEqual({
      status: "ok",
    });
    expect(fake.executions[0]).toMatchObject({
      status: "SUCCEEDED",
      resolvedAt: NOW,
      resolvedById: "u1",
    });
    expect(fake.auditEvents).toEqual([
      expect.objectContaining({
        action: "automation.execution.resolved",
        entityType: "automation_execution",
        entityId: "ex_1",
        metadata: { choice: "sent", outcome: "marked_sent", ruleId: "r1" },
      }),
    ]);
  });

  it("'sent' also works for an older day", async () => {
    uncertain({ windowStart: YESTERDAY });
    await resolveExecution("u1", "ex_1", "sent", NOW);
    expect(fake.executions[0]!.status).toBe("SUCCEEDED");
  });

  it("'retry' on the same UTC day lets the bot try again", async () => {
    uncertain();
    expect(await resolveExecution("u1", "ex_1", "retry", NOW)).toEqual({
      status: "ok",
    });
    expect(fake.executions[0]).toMatchObject({
      status: "FAILED",
      retryable: true,
      resolvedAt: NOW,
      resolvedById: "u1",
    });
    expect(fake.auditEvents[0]!.metadata).toEqual({
      choice: "retry",
      outcome: "retry_allowed",
      ruleId: "r1",
    });
  });

  it("'retry' for a past day only records the decision", async () => {
    uncertain({ windowStart: YESTERDAY });
    expect(await resolveExecution("u1", "ex_1", "retry", NOW)).toEqual({
      status: "ok",
    });
    expect(fake.executions[0]).toMatchObject({
      status: "UNCERTAIN",
      retryable: false,
      resolvedAt: NOW,
      resolvedById: "u1",
    });
    expect(fake.auditEvents[0]!.metadata).toMatchObject({
      outcome: "reviewed_only",
    });
  });

  it("'retry' is refused once the attempts are used up", async () => {
    uncertain({ attempts: 3 });
    expect(await resolveExecution("u1", "ex_1", "retry", NOW)).toEqual({
      status: "error",
      code: "cannot_retry",
    });
    expect(fake.executions[0]!.status).toBe("UNCERTAIN");
    expect(fake.auditEvents).toHaveLength(0);
  });

  it("decides only once", async () => {
    uncertain();
    await resolveExecution("u1", "ex_1", "sent", NOW);
    expect(await resolveExecution("u1", "ex_1", "retry", NOW)).toEqual({
      status: "error",
      code: "already_resolved",
    });
    expect(fake.executions[0]!.status).toBe("SUCCEEDED");
    expect(fake.auditEvents).toHaveLength(1);
  });

  it("only UNCERTAIN executions can be resolved", async () => {
    for (const status of ["PENDING", "RUNNING", "SUCCEEDED", "FAILED"]) {
      fake.executions.length = 0;
      uncertain({ status });
      expect(await resolveExecution("u1", "ex_1", "sent", NOW)).toMatchObject({
        code: "already_resolved",
      });
      expect(fake.executions[0]!.status).toBe(status);
    }
    expect(fake.auditEvents).toHaveLength(0);
  });

  it("another community's execution is not found", async () => {
    uncertain({ communityId: "com_B" });
    expect(await resolveExecution("u1", "ex_1", "sent", NOW)).toEqual({
      status: "error",
      code: "not_found",
    });
    expect(fake.executions[0]!.status).toBe("UNCERTAIN");
    expect(fake.auditEvents).toHaveLength(0);
  });
});
