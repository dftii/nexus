import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { PrismaClient } from "@/generated/prisma/client";
import {
  createAutomationEvaluator,
  STALE_AFTER_MS,
  type AutomationSender,
  type ChannelAccess,
  type SendResult,
} from "@/bot/services/automation-evaluator";
import {
  createPrismaAutomationRepository,
  type AutomationRepository,
} from "@/bot/services/automation-repository";
import { createPrismaChannelRepository } from "@/bot/services/channel-sync";
import { silentLogger } from "@/bot/services/logger";
import { executionKey, MAX_SEND_ATTEMPTS } from "@/lib/automations";
import {
  createTestPrisma,
  hasTestDatabase,
  resetTestDatabase,
} from "../helpers/test-db";
import { createCommunity, seedEvents } from "./aggregation-helpers";

const DAY = "2026-10-31";
const NOON = new Date(`${DAY}T12:00:00.000Z`);
const TODAY = new Date(`${DAY}T00:00:00.000Z`);

let channelCounter = 0;
const nextChannel = () => `7${String(++channelCounter).padStart(17, "0")}`;

describe.skipIf(!hasTestDatabase)("automation evaluator (PostgreSQL)", () => {
  let db: PrismaClient;
  let clock: Date;
  let repository: AutomationRepository;
  let sendResult: () => SendResult;
  let sender: { send: ReturnType<typeof vi.fn<AutomationSender["send"]>> };
  let access: { check: ReturnType<typeof vi.fn<ChannelAccess["check"]>> };

  beforeEach(async () => {
    db ??= createTestPrisma();
    await resetTestDatabase(db);
    clock = NOON;
    repository = createPrismaAutomationRepository(db);
    sendResult = () => ({ ok: true, messageId: "msg-1" });
    sender = { send: vi.fn(async () => sendResult()) };
    access = { check: vi.fn(() => ({ ok: true as const })) };
  });
  afterAll(async () => {
    await db?.$disconnect();
  });

  const evaluatorFor = (
    communities: Array<{ id: string; discordGuildId: string }>,
    repo: AutomationRepository = repository,
  ) =>
    createAutomationEvaluator({
      repository: repo,
      sender,
      access,
      communities: () =>
        communities.map((c) => ({
          communityId: c.id,
          guildId: c.discordGuildId,
        })),
      logger: silentLogger,
      now: () => clock,
    });

  /** A community with a target channel and one rule. */
  async function setup(
    trigger: { threshold?: number; channelId?: string | null } = {},
    ruleOver: { enabled?: boolean; actionChannelId?: string } = {},
  ) {
    const community = await createCommunity(db);
    const target = nextChannel();
    const other = nextChannel();
    await db.discordChannel.createMany({
      data: [target, other].map((id) => ({
        discordChannelId: id,
        communityId: community.id,
        discordGuildId: community.discordGuildId,
        name: id,
        type: 0,
      })),
    });
    const rule = await db.automationRule.create({
      data: {
        communityId: community.id,
        name: "rule",
        enabled: ruleOver.enabled ?? true,
        triggerType: "MESSAGE_THRESHOLD",
        triggerConfig: {
          threshold: trigger.threshold ?? 3,
          window: "UTC_DAY",
          channelId: trigger.channelId ?? null,
        },
        actionType: "SEND_CHANNEL_MESSAGE",
        actionConfig: {
          channelId: ruleOver.actionChannelId ?? target,
          content: "milestone reached",
        },
      },
    });
    return {
      community,
      rule,
      target,
      other,
      evaluator: evaluatorFor([community]),
    };
  }

  const messagesToday = (n: number, channel?: string) =>
    Array.from({ length: n }, (_, i) => ({
      at: `${DAY}T10:${String(i).padStart(2, "0")}:00.000Z`,
      channel,
    }));

  const executionOf = (ruleId: string) =>
    db.automationExecution.findUniqueOrThrow({
      where: { idempotencyKey: executionKey(ruleId, TODAY) },
    });

  it("counts the UTC day exactly: 23:59:59.999 is in, 00:00:00.000 of the next day is out", async () => {
    const { community, rule, evaluator } = await setup({ threshold: 3 });
    await seedEvents(db, community.id, [
      { at: "2026-10-30T23:59:59.999Z" }, // yesterday
      { at: `${DAY}T00:00:00.000Z` },
      { at: `${DAY}T23:59:59.999Z` },
      { at: "2026-11-01T00:00:00.000Z" }, // tomorrow
    ]);
    await evaluator.runOnce();
    expect(sender.send).not.toHaveBeenCalled();
    expect(await db.automationExecution.count()).toBe(0);

    await seedEvents(db, community.id, [{ at: `${DAY}T05:00:00.000Z` }]);
    await evaluator.runOnce();
    expect(sender.send).toHaveBeenCalledTimes(1);
    expect(await executionOf(rule.id)).toMatchObject({
      status: "SUCCEEDED",
      triggerCount: 3,
      attempts: 1,
      discordMessageId: "msg-1",
      windowStart: TODAY,
    });
  });

  it("honours the channel filter", async () => {
    const community = await createCommunity(db);
    const watched = nextChannel();
    const target = nextChannel();
    await db.discordChannel.createMany({
      data: [watched, target].map((id) => ({
        discordChannelId: id,
        communityId: community.id,
        discordGuildId: community.discordGuildId,
        name: id,
        type: 0,
      })),
    });
    await db.automationRule.create({
      data: {
        communityId: community.id,
        name: "r",
        triggerType: "MESSAGE_THRESHOLD",
        triggerConfig: { threshold: 2, window: "UTC_DAY", channelId: watched },
        actionType: "SEND_CHANNEL_MESSAGE",
        actionConfig: { channelId: target, content: "hi" },
      },
    });
    const evaluator = evaluatorFor([community]);
    await seedEvents(db, community.id, [
      ...messagesToday(1, watched),
      ...messagesToday(5, "elsewhere"),
    ]);
    await evaluator.runOnce();
    expect(sender.send).not.toHaveBeenCalled();

    await seedEvents(db, community.id, [
      { at: `${DAY}T11:00:00.000Z`, channel: watched },
    ]);
    await evaluator.runOnce();
    expect(sender.send).toHaveBeenCalledWith(target, "hi");
  });

  it("repeated evaluation sends once per day; the next UTC day sends again", async () => {
    const { community, rule, evaluator } = await setup({ threshold: 2 });
    await seedEvents(db, community.id, messagesToday(2));
    for (let i = 0; i < 3; i++) await evaluator.runOnce();
    expect(sender.send).toHaveBeenCalledTimes(1);
    expect(await db.automationExecution.count()).toBe(1);

    clock = new Date("2026-11-01T09:00:00.000Z");
    await seedEvents(db, community.id, [
      { at: "2026-11-01T01:00:00.000Z" },
      { at: "2026-11-01T02:00:00.000Z" },
    ]);
    await evaluator.runOnce();
    await evaluator.runOnce();
    expect(sender.send).toHaveBeenCalledTimes(2);
    expect(
      (await db.automationExecution.findMany({ where: { ruleId: rule.id } }))
        .map((e) => e.idempotencyKey)
        .sort(),
    ).toEqual([`${rule.id}:2026-10-31`, `${rule.id}:2026-11-01`]);
  });

  it("two evaluators running in parallel send once", async () => {
    const { community, evaluator: first } = await setup({ threshold: 1 });
    const second = evaluatorFor([community]);
    await seedEvents(db, community.id, messagesToday(1));
    sender.send.mockImplementation(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
      return sendResult();
    });
    await Promise.all([first.runOnce(), second.runOnce()]);
    expect(sender.send).toHaveBeenCalledTimes(1);
    expect(await db.automationExecution.count()).toBe(1);
  });

  it("retries a retryable FAILED up to the attempt bound, then stops", async () => {
    const { community, rule, evaluator } = await setup({ threshold: 1 });
    await seedEvents(db, community.id, messagesToday(1));
    sendResult = () => ({
      ok: false,
      status: "FAILED",
      errorCode: "RATE_LIMITED",
      retryable: true,
    });
    for (let i = 0; i < MAX_SEND_ATTEMPTS + 2; i++) await evaluator.runOnce();
    expect(sender.send).toHaveBeenCalledTimes(MAX_SEND_ATTEMPTS);
    expect(await executionOf(rule.id)).toMatchObject({
      status: "FAILED",
      attempts: MAX_SEND_ATTEMPTS,
      retryable: true,
      errorCode: "RATE_LIMITED",
    });
  });

  it("a retry that succeeds ends SUCCEEDED and clears the error", async () => {
    const { community, rule, evaluator } = await setup({ threshold: 1 });
    await seedEvents(db, community.id, messagesToday(1));
    sendResult = () => ({
      ok: false,
      status: "FAILED",
      errorCode: "RATE_LIMITED",
      retryable: true,
    });
    await evaluator.runOnce();
    sendResult = () => ({ ok: true, messageId: "later" });
    await evaluator.runOnce();
    expect(await executionOf(rule.id)).toMatchObject({
      status: "SUCCEEDED",
      attempts: 2,
      errorCode: null,
      errorMessage: null,
      discordMessageId: "later",
    });
  });

  it("a non-retryable FAILED stays failed for the day", async () => {
    const { community, rule, evaluator } = await setup({ threshold: 1 });
    await seedEvents(db, community.id, messagesToday(1));
    sendResult = () => ({
      ok: false,
      status: "FAILED",
      errorCode: "MISSING_PERMISSIONS",
      retryable: false,
    });
    await evaluator.runOnce();
    await evaluator.runOnce();
    expect(sender.send).toHaveBeenCalledTimes(1);
    expect(await executionOf(rule.id)).toMatchObject({
      status: "FAILED",
      retryable: false,
      errorCode: "MISSING_PERMISSIONS",
    });
  });

  it("failures before sending also use up the bounded tries", async () => {
    const { community, rule, evaluator } = await setup({ threshold: 1 });
    await seedEvents(db, community.id, messagesToday(1));
    access.check.mockReturnValue({
      ok: false,
      errorCode: "GUILD_UNAVAILABLE",
      retryable: true,
    });
    for (let i = 0; i < MAX_SEND_ATTEMPTS + 2; i++) await evaluator.runOnce();
    expect(access.check).toHaveBeenCalledTimes(MAX_SEND_ATTEMPTS);
    expect(sender.send).not.toHaveBeenCalled();
    expect(await executionOf(rule.id)).toMatchObject({
      status: "FAILED",
      attempts: MAX_SEND_ATTEMPTS,
    });
  });

  it("never resends an UNCERTAIN execution", async () => {
    const { community, rule, evaluator } = await setup({ threshold: 1 });
    await seedEvents(db, community.id, messagesToday(1));
    sendResult = () => ({
      ok: false,
      status: "UNCERTAIN",
      errorCode: "SEND_UNCONFIRMED",
      retryable: false,
    });
    for (let i = 0; i < 4; i++) await evaluator.runOnce();
    expect(sender.send).toHaveBeenCalledTimes(1);
    expect(await executionOf(rule.id)).toMatchObject({
      status: "UNCERTAIN",
      errorCode: "SEND_UNCONFIRMED",
    });
    clock = new Date(NOON.getTime() + 60 * 60_000);
    await evaluator.runOnce();
    expect(sender.send).toHaveBeenCalledTimes(1);
  });

  const seedExecution = (
    ruleId: string,
    communityId: string,
    channelId: string,
    over: { status: "PENDING" | "RUNNING"; updatedAt: Date; attempts?: number },
  ) =>
    db.automationExecution.create({
      data: {
        ruleId,
        communityId,
        idempotencyKey: executionKey(ruleId, TODAY),
        windowStart: TODAY,
        triggerCount: 3,
        discordChannelId: channelId,
        ...over,
      },
    });
  const staleAt = new Date(NOON.getTime() - STALE_AFTER_MS - 1000);
  const freshAt = new Date(NOON.getTime() - 60_000);

  it("a stale RUNNING execution (crash mid-send) becomes UNCERTAIN and is not resent", async () => {
    const { community, rule, target, evaluator } = await setup();
    await seedExecution(rule.id, community.id, target, {
      status: "RUNNING",
      attempts: 1,
      updatedAt: staleAt,
    });
    await evaluator.runOnce();
    expect(await executionOf(rule.id)).toMatchObject({
      status: "UNCERTAIN",
      errorCode: "INTERRUPTED",
      attempts: 1,
    });
    await evaluator.runOnce();
    expect(sender.send).not.toHaveBeenCalled();
  });

  it("a fresh RUNNING execution belongs to a live process and is left alone", async () => {
    const { community, rule, target, evaluator } = await setup();
    await seedExecution(rule.id, community.id, target, {
      status: "RUNNING",
      updatedAt: freshAt,
    });
    await evaluator.runOnce();
    expect(await executionOf(rule.id)).toMatchObject({ status: "RUNNING" });
    expect(sender.send).not.toHaveBeenCalled();
  });

  it("a stale PENDING execution (crash before sending) is resumed once", async () => {
    const { community, rule, target, evaluator } = await setup();
    await seedExecution(rule.id, community.id, target, {
      status: "PENDING",
      updatedAt: staleAt,
    });
    await evaluator.runOnce();
    await evaluator.runOnce();
    expect(sender.send).toHaveBeenCalledTimes(1);
    expect(await executionOf(rule.id)).toMatchObject({
      status: "SUCCEEDED",
      attempts: 1,
    });
  });

  it("a fresh PENDING execution is left alone", async () => {
    const { community, rule, target, evaluator } = await setup();
    await seedExecution(rule.id, community.id, target, {
      status: "PENDING",
      updatedAt: freshAt,
    });
    await evaluator.runOnce();
    expect(sender.send).not.toHaveBeenCalled();
    expect(await executionOf(rule.id)).toMatchObject({ status: "PENDING" });
  });

  it("a disabled rule never sends", async () => {
    const { community, rule, evaluator } = await setup(
      { threshold: 1 },
      { enabled: false },
    );
    await seedEvents(db, community.id, messagesToday(5));
    await evaluator.runOnce();
    expect(sender.send).not.toHaveBeenCalled();
    expect(
      await db.automationExecution.count({ where: { ruleId: rule.id } }),
    ).toBe(0);
  });

  it("a rule disabled between claim and send does not send, and may continue once re-enabled", async () => {
    const { community, rule, evaluator } = await setup({ threshold: 1 });
    await seedEvents(db, community.id, messagesToday(1));
    // Pause the rule right before the PENDING -> RUNNING transition.
    const racing: AutomationRepository = {
      ...repository,
      markRunning: async (...args) => {
        await db.automationRule.update({
          where: { id: rule.id },
          data: { enabled: false },
        });
        return repository.markRunning(...args);
      },
    };
    const racingEvaluator = evaluatorFor([community], racing);
    await racingEvaluator.runOnce();
    expect(sender.send).not.toHaveBeenCalled();
    expect(await executionOf(rule.id)).toMatchObject({
      status: "FAILED",
      retryable: true,
      errorCode: "RULE_DISABLED",
      attempts: 0,
    });

    await db.automationRule.update({
      where: { id: rule.id },
      data: { enabled: true },
    });
    await evaluator.runOnce();
    expect(sender.send).toHaveBeenCalledTimes(1);
    expect(await executionOf(rule.id)).toMatchObject({
      status: "SUCCEEDED",
      attempts: 1,
    });
  });

  it("an invalid saved config is skipped and recorded nowhere", async () => {
    const { community, rule, evaluator } = await setup({ threshold: 1 });
    await seedEvents(db, community.id, messagesToday(3));
    await db.automationRule.update({
      where: { id: rule.id },
      data: { actionConfig: { channelId: "nope", content: "" } },
    });
    await evaluator.runOnce();
    expect(sender.send).not.toHaveBeenCalled();
    expect(await db.automationExecution.count()).toBe(0);
  });

  describe("tenant isolation", () => {
    it("never counts another community's events", async () => {
      const a = await setup({ threshold: 2 });
      const b = await setup({ threshold: 2 });
      await seedEvents(db, b.community.id, messagesToday(10));
      await evaluatorFor([a.community, b.community]).runOnce();
      expect(sender.send).toHaveBeenCalledTimes(1);
      expect(sender.send).toHaveBeenCalledWith(b.target, "milestone reached");
      expect(
        await db.automationExecution.count({ where: { ruleId: a.rule.id } }),
      ).toBe(0);
    });

    it("a trigger filter naming another community's channel counts nothing", async () => {
      const a = await setup();
      const b = await setup();
      await db.automationRule.update({
        where: { id: a.rule.id },
        data: {
          triggerConfig: {
            threshold: 1,
            window: "UTC_DAY",
            channelId: b.target,
          },
        },
      });
      await seedEvents(db, b.community.id, messagesToday(5, b.target));
      await evaluatorFor([a.community]).runOnce();
      expect(sender.send).not.toHaveBeenCalled();
    });

    it("never posts to another community's channel, even if the config names it", async () => {
      const a = await setup({ threshold: 1 });
      const b = await setup();
      await db.automationRule.update({
        where: { id: a.rule.id },
        data: {
          actionConfig: { channelId: b.target, content: "hi" },
        },
      });
      await seedEvents(db, a.community.id, messagesToday(3));
      await evaluatorFor([a.community, b.community]).runOnce();
      expect(sender.send).not.toHaveBeenCalled();
      expect(await executionOf(a.rule.id)).toMatchObject({
        status: "FAILED",
        retryable: false,
        errorCode: "CHANNEL_NOT_IN_COMMUNITY",
      });
    });

    it("fails a deleted channel and an unsynced channel without sending", async () => {
      const { community, rule, target, evaluator } = await setup({
        threshold: 1,
      });
      await seedEvents(db, community.id, messagesToday(1));
      await db.discordChannel.update({
        where: { discordChannelId: target },
        data: { deletedAt: NOON },
      });
      await evaluator.runOnce();
      expect(await executionOf(rule.id)).toMatchObject({
        status: "FAILED",
        errorCode: "CHANNEL_NOT_FOUND",
      });

      const unsynced = await setup(
        { threshold: 1 },
        { actionChannelId: nextChannel() },
      );
      await seedEvents(db, unsynced.community.id, messagesToday(1));
      await unsynced.evaluator.runOnce();
      expect(await executionOf(unsynced.rule.id)).toMatchObject({
        errorCode: "CHANNEL_NOT_IN_COMMUNITY",
      });
      expect(sender.send).not.toHaveBeenCalled();
    });

    it("ignores rules of communities the bot does not know", async () => {
      const { community } = await setup({ threshold: 1 });
      await seedEvents(db, community.id, messagesToday(3));
      await evaluatorFor([]).runOnce();
      expect(sender.send).not.toHaveBeenCalled();
      expect(await db.automationExecution.count()).toBe(0);
    });
  });

  it("a database error during a pass does not crash the evaluator and the next pass recovers", async () => {
    const { community, rule } = await setup({ threshold: 1 });
    await seedEvents(db, community.id, messagesToday(1));
    let failures = 1;
    const flaky: AutomationRepository = {
      ...repository,
      countMessages: async (...args) => {
        if (failures-- > 0) throw new Error("connection lost");
        return repository.countMessages(...args);
      },
    };
    const evaluator = evaluatorFor([community], flaky);
    expect(await evaluator.runOnce()).toMatchObject({ errors: 1 });
    expect(sender.send).not.toHaveBeenCalled();
    expect(await evaluator.runOnce()).toMatchObject({
      errors: 0,
      succeeded: 1,
    });
    expect(await executionOf(rule.id)).toMatchObject({ status: "SUCCEEDED" });

    const listing: AutomationRepository = {
      ...repository,
      listEnabledRules: async () => {
        throw new Error("connection lost");
      },
    };
    expect(await evaluatorFor([community], listing).runOnce()).toBeNull();
  });

  it("stores whether the bot can post in each synced channel", async () => {
    const community = await createCommunity(db);
    const guildId = community.discordGuildId;
    const channels = createPrismaChannelRepository(db);
    await channels.upsertChannels(
      community.id,
      guildId,
      [
        { id: "c-yes", guildId, name: "a", type: 0, botCanSend: true },
        { id: "c-no", guildId, name: "b", type: 0, botCanSend: false },
        { id: "c-unknown", guildId, name: "c", type: 2 },
      ],
      NOON,
    );
    const read = async () =>
      Object.fromEntries(
        (await db.discordChannel.findMany()).map((c) => [
          c.discordChannelId,
          c.botCanSend,
        ]),
      );
    expect(await read()).toEqual({
      "c-yes": true,
      "c-no": false,
      "c-unknown": null,
    });
    await channels.upsertChannels(
      community.id,
      guildId,
      [{ id: "c-no", guildId, name: "b", type: 0, botCanSend: true }],
      NOON,
    );
    expect((await read())["c-no"]).toBe(true);
  });
});
