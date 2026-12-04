import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createAutomationEvaluator,
  decideExecution,
  STALE_AFTER_MS,
  type AutomationSender,
  type ChannelAccess,
} from "@/bot/services/automation-evaluator";
import type {
  AutomationRepository,
  ExecutionRow,
  RuleRow,
} from "@/bot/services/automation-repository";
import type { Logger } from "@/bot/services/logger";
import { executionKey, MAX_SEND_ATTEMPTS } from "@/lib/automations";

const NOW = new Date("2026-10-31T12:00:00.000Z");
const TODAY = new Date("2026-10-31T00:00:00.000Z");
const TOMORROW = new Date("2026-11-01T00:00:00.000Z");
const CHANNEL = "123456789012345678";
const TARGET = "223456789012345678";
const OLD = new Date(NOW.getTime() - STALE_AFTER_MS - 1);

const rule = (over: Partial<RuleRow> = {}): RuleRow => ({
  id: "r1",
  communityId: "com1",
  triggerConfig: { threshold: 5, window: "UTC_DAY", channelId: null },
  actionConfig: { channelId: TARGET, content: "secret text" },
  ...over,
});

const execution = (over: Partial<ExecutionRow> = {}): ExecutionRow => ({
  id: "e1",
  status: "PENDING",
  attempts: 0,
  retryable: false,
  updatedAt: NOW,
  ...over,
});

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => (resolve = r));
  return { promise, resolve };
}

function setup(rules: RuleRow[] = [rule()]) {
  const logs: Array<{ event: string; fields?: Record<string, unknown> }> = [];
  const log = (event: string, fields?: Record<string, unknown>) => {
    logs.push({ event, fields });
  };
  const logger: Logger = {
    debug: () => undefined,
    info: log,
    warn: log,
    error: log,
  };
  const repository = {
    listEnabledRules: vi.fn<AutomationRepository["listEnabledRules"]>(
      async () => rules,
    ),
    findExecution: vi.fn<AutomationRepository["findExecution"]>(
      async () => null,
    ),
    countMessages: vi.fn<AutomationRepository["countMessages"]>(async () => 5),
    channelState: vi.fn<AutomationRepository["channelState"]>(
      async () => "active",
    ),
    claim: vi.fn<AutomationRepository["claim"]>(async () => "e1"),
    reclaimFailed: vi.fn<AutomationRepository["reclaimFailed"]>(
      async () => true,
    ),
    reclaimStalePending: vi.fn<AutomationRepository["reclaimStalePending"]>(
      async () => true,
    ),
    interruptStaleRunning: vi.fn<AutomationRepository["interruptStaleRunning"]>(
      async () => true,
    ),
    markRunning: vi.fn<AutomationRepository["markRunning"]>(async () => ({
      outcome: "running" as const,
      attempts: 1,
    })),
    finish: vi.fn<AutomationRepository["finish"]>(async () => true),
  } satisfies AutomationRepository;
  const sender = {
    send: vi.fn<AutomationSender["send"]>(async () => ({
      ok: true as const,
      messageId: "m1",
    })),
  };
  const access = {
    check: vi.fn<ChannelAccess["check"]>(() => ({ ok: true as const })),
  };
  const evaluator = createAutomationEvaluator({
    repository,
    sender,
    access,
    communities: () => [{ communityId: "com1", guildId: "g1" }],
    logger,
    now: () => NOW,
    intervalMs: 1000,
  });
  return { repository, sender, access, evaluator, logs };
}

afterEach(() => vi.useRealTimers());

describe("decideExecution", () => {
  const base = { attempts: 0, retryable: false, updatedAt: NOW };

  it("evaluates when there is no execution today", () => {
    expect(decideExecution(null, NOW)).toEqual({ kind: "evaluate" });
  });

  it("never touches SUCCEEDED or UNCERTAIN", () => {
    expect(decideExecution({ ...base, status: "SUCCEEDED" }, NOW)).toEqual({
      kind: "skip",
      reason: "succeeded",
    });
    expect(
      decideExecution({ ...base, status: "UNCERTAIN", updatedAt: OLD }, NOW),
    ).toEqual({ kind: "skip", reason: "uncertain" });
  });

  it("retries FAILED only when retryable and under the attempt bound", () => {
    const failed = { ...base, status: "FAILED" as const };
    expect(decideExecution({ ...failed, retryable: true }, NOW).kind).toBe(
      "reclaim_failed",
    );
    expect(
      decideExecution(
        { ...failed, retryable: true, attempts: MAX_SEND_ATTEMPTS - 1 },
        NOW,
      ).kind,
    ).toBe("reclaim_failed");
    expect(
      decideExecution(
        { ...failed, retryable: true, attempts: MAX_SEND_ATTEMPTS },
        NOW,
      ),
    ).toEqual({ kind: "skip", reason: "failed_final" });
    expect(decideExecution(failed, NOW)).toEqual({
      kind: "skip",
      reason: "failed_final",
    });
  });

  it("resumes only stale PENDING and interrupts only stale RUNNING", () => {
    const fresh = new Date(NOW.getTime() - STALE_AFTER_MS + 1);
    expect(
      decideExecution({ ...base, status: "PENDING", updatedAt: fresh }, NOW),
    ).toEqual({ kind: "skip", reason: "in_progress" });
    expect(
      decideExecution({ ...base, status: "PENDING", updatedAt: OLD }, NOW).kind,
    ).toBe("reclaim_pending");
    expect(
      decideExecution({ ...base, status: "RUNNING", updatedAt: fresh }, NOW),
    ).toEqual({ kind: "skip", reason: "in_progress" });
    expect(
      decideExecution({ ...base, status: "RUNNING", updatedAt: OLD }, NOW).kind,
    ).toBe("interrupt_running");
  });
});

describe("evaluator: trigger", () => {
  it("counts today's UTC window and claims once the threshold is reached", async () => {
    const { evaluator, repository, sender } = setup();
    const summary = await evaluator.runOnce();
    expect(summary).toMatchObject({ rules: 1, succeeded: 1, errors: 0 });
    expect(repository.countMessages).toHaveBeenCalledWith(
      "com1",
      TODAY,
      TOMORROW,
      null,
    );
    expect(repository.findExecution).toHaveBeenCalledWith(
      executionKey("r1", TODAY),
    );
    expect(repository.claim).toHaveBeenCalledWith(
      expect.objectContaining({
        ruleId: "r1",
        communityId: "com1",
        key: "r1:2026-10-31",
        windowStart: TODAY,
        triggerCount: 5,
        channelId: TARGET,
      }),
      NOW,
    );
    expect(sender.send).toHaveBeenCalledWith(TARGET, "secret text");
    expect(repository.finish).toHaveBeenCalledWith(
      "e1",
      "RUNNING",
      { status: "SUCCEEDED", retryable: false, messageId: "m1" },
      NOW,
    );
  });

  it("does nothing below the threshold", async () => {
    const { evaluator, repository, sender } = setup();
    repository.countMessages.mockResolvedValue(4);
    expect(await evaluator.runOnce()).toMatchObject({ succeeded: 0 });
    expect(repository.claim).not.toHaveBeenCalled();
    expect(sender.send).not.toHaveBeenCalled();
  });

  it("passes the channel filter to the count", async () => {
    const { evaluator, repository } = setup([
      rule({
        triggerConfig: { threshold: 2, window: "UTC_DAY", channelId: CHANNEL },
      }),
    ]);
    await evaluator.runOnce();
    expect(repository.countMessages).toHaveBeenCalledWith(
      "com1",
      TODAY,
      TOMORROW,
      CHANNEL,
    );
  });

  it("skips a rule when another evaluator won the claim", async () => {
    const { evaluator, repository, sender } = setup();
    repository.claim.mockResolvedValue(null);
    expect(await evaluator.runOnce()).toMatchObject({
      succeeded: 0,
      errors: 0,
    });
    expect(sender.send).not.toHaveBeenCalled();
    expect(repository.markRunning).not.toHaveBeenCalled();
  });

  it("only evaluates the rules the repository returns for known communities", async () => {
    const { evaluator, repository } = setup();
    await evaluator.runOnce();
    expect(repository.listEnabledRules).toHaveBeenCalledWith(["com1"]);
  });

  it("ignores a rule whose community the bot does not know", async () => {
    const { evaluator, repository, sender } = setup([
      rule({ communityId: "other" }),
    ]);
    await evaluator.runOnce();
    expect(repository.findExecution).not.toHaveBeenCalled();
    expect(sender.send).not.toHaveBeenCalled();
  });

  it.each([
    ["bad trigger", { triggerConfig: { threshold: 0 } }],
    ["bad action", { actionConfig: { channelId: "x", content: "" } }],
    ["null config", { triggerConfig: null }],
  ])(
    "skips an invalid config (%s) without sending or writing",
    async (_n, over) => {
      const { evaluator, repository, sender, logs } = setup([rule(over)]);
      await evaluator.runOnce();
      expect(repository.findExecution).not.toHaveBeenCalled();
      expect(repository.claim).not.toHaveBeenCalled();
      expect(sender.send).not.toHaveBeenCalled();
      expect(logs.some((l) => l.event === "automation_rule_invalid")).toBe(
        true,
      );
    },
  );
});

describe("evaluator: existing executions", () => {
  it.each(["SUCCEEDED", "UNCERTAIN"] as const)("skips %s", async (status) => {
    const { evaluator, repository, sender } = setup();
    repository.findExecution.mockResolvedValue(execution({ status }));
    await evaluator.runOnce();
    expect(repository.countMessages).not.toHaveBeenCalled();
    expect(sender.send).not.toHaveBeenCalled();
  });

  it("retries a retryable FAILED execution with the attempt bound", async () => {
    const { evaluator, repository, sender } = setup();
    repository.findExecution.mockResolvedValue(
      execution({ status: "FAILED", retryable: true, attempts: 1 }),
    );
    await evaluator.runOnce();
    expect(repository.reclaimFailed).toHaveBeenCalledWith(
      "e1",
      MAX_SEND_ATTEMPTS,
      NOW,
    );
    expect(repository.countMessages).not.toHaveBeenCalled();
    expect(sender.send).toHaveBeenCalledTimes(1);
  });

  it("stops retrying at the bound, and never retries non-retryable FAILED", async () => {
    const { evaluator, repository, sender } = setup();
    repository.findExecution.mockResolvedValueOnce(
      execution({
        status: "FAILED",
        retryable: true,
        attempts: MAX_SEND_ATTEMPTS,
      }),
    );
    await evaluator.runOnce();
    repository.findExecution.mockResolvedValueOnce(
      execution({ status: "FAILED", retryable: false, attempts: 1 }),
    );
    await evaluator.runOnce();
    expect(repository.reclaimFailed).not.toHaveBeenCalled();
    expect(sender.send).not.toHaveBeenCalled();
  });

  it("does not send when the retry re-claim is lost", async () => {
    const { evaluator, repository, sender } = setup();
    repository.findExecution.mockResolvedValue(
      execution({ status: "FAILED", retryable: true }),
    );
    repository.reclaimFailed.mockResolvedValue(false);
    await evaluator.runOnce();
    expect(sender.send).not.toHaveBeenCalled();
  });

  it("resumes a stale PENDING execution and leaves a fresh one alone", async () => {
    const { evaluator, repository, sender } = setup();
    repository.findExecution.mockResolvedValueOnce(execution());
    await evaluator.runOnce();
    expect(sender.send).not.toHaveBeenCalled();

    repository.findExecution.mockResolvedValueOnce(
      execution({ updatedAt: OLD }),
    );
    await evaluator.runOnce();
    expect(repository.reclaimStalePending).toHaveBeenCalledWith(
      "e1",
      new Date(NOW.getTime() - STALE_AFTER_MS),
      NOW,
    );
    expect(sender.send).toHaveBeenCalledTimes(1);
  });

  it("turns a stale RUNNING execution into UNCERTAIN without sending", async () => {
    const { evaluator, repository, sender } = setup();
    repository.findExecution.mockResolvedValue(
      execution({ status: "RUNNING", updatedAt: OLD }),
    );
    expect(await evaluator.runOnce()).toMatchObject({ uncertain: 1 });
    expect(repository.interruptStaleRunning).toHaveBeenCalledTimes(1);
    expect(sender.send).not.toHaveBeenCalled();
  });

  it("leaves a fresh RUNNING execution alone (another process is sending)", async () => {
    const { evaluator, repository, sender } = setup();
    repository.findExecution.mockResolvedValue(
      execution({ status: "RUNNING" }),
    );
    await evaluator.runOnce();
    expect(repository.interruptStaleRunning).not.toHaveBeenCalled();
    expect(sender.send).not.toHaveBeenCalled();
  });
});

describe("evaluator: checks before sending", () => {
  it.each([
    ["foreign", "CHANNEL_NOT_IN_COMMUNITY"],
    ["deleted", "CHANNEL_NOT_FOUND"],
  ] as const)("a %s channel fails as %s without retry", async (state, code) => {
    const { evaluator, repository, sender } = setup();
    repository.channelState.mockResolvedValue(state);
    expect(await evaluator.runOnce()).toMatchObject({ failed: 1 });
    expect(repository.finish).toHaveBeenCalledWith(
      "e1",
      "PENDING",
      {
        status: "FAILED",
        retryable: false,
        errorCode: code,
        countAttempt: true,
      },
      NOW,
    );
    expect(repository.markRunning).not.toHaveBeenCalled();
    expect(sender.send).not.toHaveBeenCalled();
  });

  it("uses the Gateway check result (code and retryability)", async () => {
    const { evaluator, repository, sender, access } = setup();
    access.check.mockReturnValue({
      ok: false,
      errorCode: "GUILD_UNAVAILABLE",
      retryable: true,
    });
    await evaluator.runOnce();
    expect(access.check).toHaveBeenCalledWith("g1", TARGET);
    expect(repository.finish).toHaveBeenCalledWith(
      "e1",
      "PENDING",
      {
        status: "FAILED",
        retryable: true,
        errorCode: "GUILD_UNAVAILABLE",
        countAttempt: true,
      },
      NOW,
    );
    expect(sender.send).not.toHaveBeenCalled();
  });

  it("a rule disabled between claim and send is FAILED RULE_DISABLED, retryable, never sent", async () => {
    const { evaluator, repository, sender } = setup();
    repository.markRunning.mockResolvedValue({ outcome: "rule_disabled" });
    await evaluator.runOnce();
    expect(repository.finish).toHaveBeenCalledWith(
      "e1",
      "PENDING",
      { status: "FAILED", retryable: true, errorCode: "RULE_DISABLED" },
      NOW,
    );
    expect(sender.send).not.toHaveBeenCalled();
  });

  it("does not send when the PENDING -> RUNNING transition was lost", async () => {
    const { evaluator, repository, sender } = setup();
    repository.markRunning.mockResolvedValue({ outcome: "lost" });
    await evaluator.runOnce();
    expect(sender.send).not.toHaveBeenCalled();
    expect(repository.finish).not.toHaveBeenCalled();
  });
});

describe("evaluator: send outcomes", () => {
  it("records a classified failure from the sender", async () => {
    const { evaluator, repository, sender } = setup();
    sender.send.mockResolvedValue({
      ok: false,
      status: "FAILED",
      errorCode: "RATE_LIMITED",
      retryable: true,
    });
    expect(await evaluator.runOnce()).toMatchObject({ failed: 1 });
    expect(repository.finish).toHaveBeenCalledWith(
      "e1",
      "RUNNING",
      { status: "FAILED", retryable: true, errorCode: "RATE_LIMITED" },
      NOW,
    );
    expect(sender.send).toHaveBeenCalledTimes(1); // never retried in the pass
  });

  it("records UNCERTAIN, also when the sender throws", async () => {
    const { evaluator, repository, sender } = setup();
    sender.send.mockRejectedValue(new Error("boom"));
    expect(await evaluator.runOnce()).toMatchObject({ uncertain: 1 });
    expect(repository.finish).toHaveBeenCalledWith(
      "e1",
      "RUNNING",
      { status: "UNCERTAIN", retryable: false, errorCode: "SEND_UNCONFIRMED" },
      NOW,
    );
  });

  it("logs ids, status and attempts but never the text", async () => {
    const { evaluator, logs } = setup();
    await evaluator.runOnce();
    const executed = logs.find((l) => l.event === "automation_executed");
    expect(executed?.fields).toEqual({
      ruleId: "r1",
      communityId: "com1",
      status: "SUCCEEDED",
      errorCode: null,
      attempts: 1,
    });
    expect(JSON.stringify(logs)).not.toContain("secret text");
  });
});

describe("evaluator: resilience and scheduling", () => {
  it("isolates a failing rule from the others", async () => {
    const { evaluator, repository, sender, logs } = setup([
      rule({ id: "bad" }),
      rule({ id: "good" }),
    ]);
    repository.findExecution.mockRejectedValueOnce(new Error("db down"));
    expect(await evaluator.runOnce()).toMatchObject({
      errors: 1,
      succeeded: 1,
    });
    expect(sender.send).toHaveBeenCalledTimes(1);
    expect(
      logs.find((l) => l.event === "automation_rule_failed")?.fields,
    ).toMatchObject({ ruleId: "bad", communityId: "com1" });
  });

  it("survives a failing rule listing and recovers on the next pass", async () => {
    const { evaluator, repository } = setup();
    repository.listEnabledRules.mockRejectedValueOnce(new Error("db down"));
    expect(await evaluator.runOnce()).toBeNull();
    expect(await evaluator.runOnce()).toMatchObject({ succeeded: 1 });
  });

  it("is single-flight: an overlapping pass is skipped", async () => {
    const { evaluator, repository, sender } = setup();
    const gate = deferred();
    repository.claim.mockImplementationOnce(async () => {
      await gate.promise;
      return "e1";
    });
    const first = evaluator.runOnce();
    expect(await evaluator.runOnce()).toBeNull();
    gate.resolve();
    expect(await first).not.toBeNull();
    expect(sender.send).toHaveBeenCalledTimes(1);
    expect(await evaluator.runOnce()).not.toBeNull();
  });

  it("start runs a catch-up pass at once, then every interval, until stop", async () => {
    vi.useFakeTimers();
    const { evaluator, repository } = setup();
    evaluator.start();
    evaluator.start(); // idempotent
    await vi.advanceTimersByTimeAsync(0);
    expect(repository.listEnabledRules).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1000);
    expect(repository.listEnabledRules).toHaveBeenCalledTimes(2);
    await evaluator.stop();
    await vi.advanceTimersByTimeAsync(5000);
    expect(repository.listEnabledRules).toHaveBeenCalledTimes(2);
  });

  it("stop waits for the pass in flight and starts no further rule", async () => {
    const { evaluator, repository, sender } = setup([
      rule({ id: "a" }),
      rule({ id: "b" }),
    ]);
    const gate = deferred();
    repository.claim.mockImplementationOnce(async () => {
      await gate.promise;
      return "e1";
    });
    const run = evaluator.runOnce();
    await vi.waitFor(() => expect(repository.claim).toHaveBeenCalledTimes(1));
    let stopped = false;
    const stopping = evaluator.stop().then(() => (stopped = true));
    await Promise.resolve();
    expect(stopped).toBe(false);
    gate.resolve();
    await stopping;
    await run;
    expect(sender.send).toHaveBeenCalledTimes(1); // the in-flight send finished
    expect(repository.claim).toHaveBeenCalledTimes(1); // rule "b" never started
    expect(await evaluator.runOnce()).toBeNull();
  });

  it("stop gives up after the timeout", async () => {
    vi.useFakeTimers();
    const { evaluator, repository } = setup();
    repository.listEnabledRules.mockImplementationOnce(
      () => new Promise(() => undefined),
    );
    void evaluator.runOnce();
    const stopping = evaluator.stop(500);
    await vi.advanceTimersByTimeAsync(500);
    await expect(stopping).resolves.toBeUndefined();
  });
});
