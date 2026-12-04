import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  rules: vi.fn(),
  ruleOne: vi.fn(),
  executions: vi.fn(),
  channels: vi.fn(),
  getActiveCommunity: vi.fn(),
  community: vi.fn(),
}));
vi.mock("@/server/db", () => ({
  getDb: () => ({
    automationRule: {
      findMany: mocks.rules,
      findFirst: mocks.ruleOne,
    },
    automationExecution: { findMany: mocks.executions },
    discordChannel: { findMany: mocks.channels },
    community: { findUnique: mocks.community },
  }),
}));
vi.mock("@/server/communities", () => ({
  getActiveCommunity: mocks.getActiveCommunity,
}));

import { loadOverview, loadRuleForm } from "@/server/automations/queries";
import {
  getAutomationsPage,
  getRuleFormPage,
} from "@/server/automations/context";

const CH = "100000000000000001";
const NOW = new Date("2026-10-31T12:00:00.000Z");

const validRule = (id: string, name: string) => ({
  id,
  name,
  enabled: true,
  triggerConfig: { threshold: 5, window: "UTC_DAY", channelId: null },
  actionConfig: { channelId: CH, content: "hello" },
});
const execution = (id: string, ruleId: string, createdAt: string) => ({
  id,
  ruleId,
  status: "FAILED",
  windowStart: new Date("2026-10-31T00:00:00.000Z"),
  triggerCount: 7,
  attempts: 1,
  retryable: true,
  discordChannelId: CH,
  discordMessageId: null,
  errorCode: "MISSING_PERMISSIONS",
  resolvedAt: null,
  createdAt: new Date(createdAt),
  rule: { name: `name of ${ruleId}` },
});

beforeEach(() => {
  for (const m of Object.values(mocks)) m.mockReset();
  mocks.channels.mockResolvedValue([
    {
      discordChannelId: CH,
      name: "general",
      type: 0,
      botCanSend: true,
      deletedAt: null,
    },
    {
      discordChannelId: "100000000000000002",
      name: "old",
      type: 0,
      botCanSend: null,
      deletedAt: NOW,
    },
  ]);
});

describe("loadOverview", () => {
  it("filters every query by the community and joins the last execution", async () => {
    mocks.rules.mockResolvedValue([
      validRule("r1", "One"),
      {
        ...validRule("r2", "Broken"),
        triggerConfig: { threshold: "lots" },
      },
    ]);
    mocks.executions
      .mockResolvedValueOnce([
        execution("e2", "r1", "2026-10-31T10:00:00Z"),
        execution("e1", "r1", "2026-10-30T10:00:00Z"),
      ])
      .mockResolvedValueOnce([execution("e2", "r1", "2026-10-31T10:00:00Z")]);

    const overview = await loadOverview("com_A");

    expect(mocks.rules.mock.calls[0]![0].where).toEqual({
      communityId: "com_A",
    });
    expect(mocks.executions.mock.calls[0]![0]).toMatchObject({
      where: { communityId: "com_A" },
      orderBy: { createdAt: "desc" },
      take: 50,
    });
    expect(mocks.executions.mock.calls[1]![0].where).toEqual({
      communityId: "com_A",
    });
    expect(mocks.channels.mock.calls[0]![0].where).toEqual({
      communityId: "com_A",
    });

    expect(overview.rules[0]).toMatchObject({
      id: "r1",
      config: {
        trigger: { threshold: 5, channelId: null },
        action: { channelId: CH, content: "hello" },
      },
      lastExecution: {
        id: "e2",
        status: "FAILED",
        errorCode: "MISSING_PERMISSIONS",
      },
    });
    // Stored JSON that no longer validates is surfaced, not trusted.
    expect(overview.rules[1]).toMatchObject({ id: "r2", config: null });
    expect(overview.rules[1]!.lastExecution).toBeNull();
    expect(overview.executions.map((e) => e.id)).toEqual(["e2", "e1"]);
    expect(overview.executions[0]).toMatchObject({ ruleName: "name of r1" });
    // Deleted channels are kept (labels), flagged.
    expect(overview.channels.map((c) => [c.name, c.deleted])).toEqual([
      ["general", false],
      ["old", true],
    ]);
  });

  it("never exposes the stored error text, only the code", async () => {
    mocks.rules.mockResolvedValue([]);
    mocks.executions.mockResolvedValue([
      {
        ...execution("e1", "r1", "2026-10-31T10:00:00Z"),
        errorMessage: "leak",
      },
    ]);
    const overview = await loadOverview("com_A");
    expect(JSON.stringify(overview)).not.toContain("leak");
  });
});

describe("loadRuleForm", () => {
  it("looks the rule up inside the community and offers live channels only", async () => {
    mocks.ruleOne.mockResolvedValue(validRule("r1", "One"));
    const form = await loadRuleForm("com_A", "r1");
    expect(mocks.ruleOne.mock.calls[0]![0].where).toEqual({
      id: "r1",
      communityId: "com_A",
    });
    expect(form.rule?.id).toBe("r1");
    expect(form.channels.map((c) => c.name)).toEqual(["general"]);
  });

  it("returns no rule for a foreign id and skips the lookup for create", async () => {
    mocks.ruleOne.mockResolvedValue(null);
    expect((await loadRuleForm("com_A", "rB")).rule).toBeNull();
    mocks.ruleOne.mockClear();
    expect((await loadRuleForm("com_A", null)).rule).toBeNull();
    expect(mocks.ruleOne).not.toHaveBeenCalled();
  });
});

describe("page loaders", () => {
  const community = (role: string) => ({
    id: "com_A",
    discordGuildId: "111111111111111111",
    name: "A",
    iconUrl: null,
    role,
    botConnected: true,
  });

  beforeEach(() => {
    mocks.rules.mockResolvedValue([]);
    mocks.executions.mockResolvedValue([]);
    mocks.ruleOne.mockResolvedValue(null);
    mocks.community.mockResolvedValue({
      botConnectedAt: new Date("2026-10-01T00:00:00Z"),
      botLastSeenAt: NOW,
      analyticsFinalizedThrough: null,
      analyticsAggregatedAt: null,
    });
  });

  it.each(["MODERATOR", "MEMBER"])(
    "reads no automation data for a %s",
    async (role) => {
      mocks.getActiveCommunity.mockResolvedValue(community(role));
      const page = await getAutomationsPage("u1", NOW);
      const form = await getRuleFormPage("u1", "r1", NOW);
      expect(page).toMatchObject({ status: "ok", activity: null });
      expect(form).toMatchObject({ status: "ok", activity: null });
      expect(mocks.rules).not.toHaveBeenCalled();
      expect(mocks.ruleOne).not.toHaveBeenCalled();
      expect(mocks.channels).not.toHaveBeenCalled();
    },
  );

  it("uses the active community's id for an administrator", async () => {
    mocks.getActiveCommunity.mockResolvedValue(community("ADMIN"));
    const page = await getAutomationsPage("u1", NOW);
    expect(page).toMatchObject({ status: "ok", activity: { rules: [] } });
    expect(mocks.rules.mock.calls[0]![0].where).toEqual({
      communityId: "com_A",
    });
    expect(mocks.getActiveCommunity).toHaveBeenCalledWith("u1");
  });

  it("loads nothing while the bot is not installed", async () => {
    mocks.getActiveCommunity.mockResolvedValue(community("OWNER"));
    mocks.community.mockResolvedValue({
      botConnectedAt: null,
      botLastSeenAt: null,
      analyticsFinalizedThrough: null,
      analyticsAggregatedAt: null,
    });
    expect(await getAutomationsPage("u1", NOW)).toMatchObject({
      status: "ok",
      activity: null,
    });
    expect(mocks.rules).not.toHaveBeenCalled();
  });

  it("turns a database failure into a typed error", async () => {
    mocks.getActiveCommunity.mockResolvedValue(community("OWNER"));
    mocks.rules.mockRejectedValue(new Error("postgres://secret"));
    const result = await getAutomationsPage("u1", NOW);
    expect(result).toMatchObject({ status: "error" });
    expect(JSON.stringify(result)).not.toContain("secret");
  });
});
