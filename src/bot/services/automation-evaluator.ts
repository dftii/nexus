import {
  executionKey,
  MAX_SEND_ATTEMPTS,
  messageThresholdTriggerSchema,
  sendChannelMessageActionSchema,
  type ExecutionErrorCode,
  type SendChannelMessageAction,
} from "@/lib/automations";
import { addUtcDays, startOfUtcDay } from "@/lib/utc-day";
import type {
  AutomationRepository,
  Completion,
  ExecutionRow,
  RuleRow,
} from "./automation-repository";
import { describeError, type Logger } from "./logger";

export const AUTOMATION_INTERVAL_MS = 60 * 1000;
/** A PENDING/RUNNING execution untouched this long belongs to a dead process. */
export const STALE_AFTER_MS = 5 * 60 * 1000;
const STOP_TIMEOUT_MS = 10_000;

/** Port over discord.js: posts the text, never throws, classifies the outcome. */
export type SendResult =
  | { ok: true; messageId: string }
  | {
      ok: false;
      /** FAILED: Discord answered or nothing was sent. UNCERTAIN: no answer. */
      status: "FAILED" | "UNCERTAIN";
      errorCode: ExecutionErrorCode;
      retryable: boolean;
    };

export interface AutomationSender {
  send(channelId: string, content: string): Promise<SendResult>;
}

export type ChannelCheck =
  | { ok: true }
  | { ok: false; errorCode: ExecutionErrorCode; retryable: boolean };

/** Port over the Gateway cache (no REST): can the bot post in this channel? */
export interface ChannelAccess {
  check(guildId: string, channelId: string): ChannelCheck;
}

export type Decision =
  /** No execution today: count, and claim it if the threshold is reached. */
  | { kind: "evaluate" }
  | { kind: "reclaim_failed" }
  | { kind: "reclaim_pending" }
  | { kind: "interrupt_running" }
  | {
      kind: "skip";
      reason: "succeeded" | "uncertain" | "failed_final" | "in_progress";
    };

/**
 * What to do with today's execution of a rule. Pure: no I/O, no clock reads.
 * UNCERTAIN is never retried automatically (the message may exist).
 */
export function decideExecution(
  existing: Pick<
    ExecutionRow,
    "status" | "attempts" | "retryable" | "updatedAt"
  > | null,
  now: Date,
): Decision {
  if (!existing) return { kind: "evaluate" };
  const stale = now.getTime() - existing.updatedAt.getTime() >= STALE_AFTER_MS;
  switch (existing.status) {
    case "SUCCEEDED":
      return { kind: "skip", reason: "succeeded" };
    case "UNCERTAIN":
      return { kind: "skip", reason: "uncertain" };
    case "FAILED":
      return existing.retryable && existing.attempts < MAX_SEND_ATTEMPTS
        ? { kind: "reclaim_failed" }
        : { kind: "skip", reason: "failed_final" };
    case "PENDING":
      // Crashed after claiming but before sending: safe to resume.
      return stale
        ? { kind: "reclaim_pending" }
        : { kind: "skip", reason: "in_progress" };
    case "RUNNING":
      // Crashed mid-send: it may have posted, so it is not resumed.
      return stale
        ? { kind: "interrupt_running" }
        : { kind: "skip", reason: "in_progress" };
  }
}

export interface RunSummary {
  communities: number;
  rules: number;
  succeeded: number;
  failed: number;
  uncertain: number;
  /** Rules whose evaluation threw (database errors); retried next pass. */
  errors: number;
  durationMs: number;
}

export interface AutomationEvaluator {
  /** Catch-up pass now, then one every interval. Idempotent. */
  start(): void;
  /** Stop the timer and wait (bounded) for the pass in flight. */
  stop(timeoutMs?: number): Promise<void>;
  /** One full pass. `null` when skipped (a pass is in flight, or stopped). */
  runOnce(): Promise<RunSummary | null>;
}

type Outcome = "skipped" | "invalid" | "succeeded" | "failed" | "uncertain";

/**
 * Evaluates enabled MESSAGE_THRESHOLD rules of the communities the bot knows
 * and posts each rule's message at most once per UTC day. The database is the
 * source of truth: a unique idempotency key plus conditional updates decide
 * who may send, so overlapping passes, two bot processes or a restart can not
 * post twice. Nothing is retried inside a pass; bounded retries (retryable
 * FAILED only) happen on later passes. Message text and author ids are never
 * logged.
 */
export function createAutomationEvaluator(deps: {
  repository: AutomationRepository;
  sender: AutomationSender;
  access: ChannelAccess;
  /** Communities the bot knows (allowlisted, existing in NEXUS). */
  communities: () => Array<{ communityId: string; guildId: string }>;
  logger: Logger;
  now?: () => Date;
  intervalMs?: number;
}): AutomationEvaluator {
  const { repository, sender, access, logger } = deps;
  const now = deps.now ?? (() => new Date());
  const intervalMs = deps.intervalMs ?? AUTOMATION_INTERVAL_MS;
  let timer: ReturnType<typeof setInterval> | undefined;
  let inFlight: Promise<RunSummary | null> | null = null;
  let stopped = false;

  const logExecuted = (
    rule: RuleRow,
    status: string,
    attempts: number,
    errorCode?: ExecutionErrorCode,
  ) =>
    logger.info("automation_executed", {
      ruleId: rule.id,
      communityId: rule.communityId,
      status,
      errorCode: errorCode ?? null,
      attempts,
    });

  /** Claimed (or re-claimed) PENDING execution -> checks -> send -> result. */
  const execute = async (
    rule: RuleRow,
    guildId: string,
    action: SendChannelMessageAction,
    executionId: string,
    attemptsBefore: number,
  ): Promise<Outcome> => {
    // A failure before sending: nothing was posted, so the code decides retry.
    const failBeforeSend = async (
      errorCode: ExecutionErrorCode,
      retryable: boolean,
    ): Promise<Outcome> => {
      await repository.finish(
        executionId,
        "PENDING",
        { status: "FAILED", retryable, errorCode, countAttempt: true },
        now(),
      );
      logExecuted(rule, "FAILED", attemptsBefore + 1, errorCode);
      return "failed";
    };

    const channel = await repository.channelState(
      rule.communityId,
      action.channelId,
    );
    if (channel !== "active") {
      return failBeforeSend(
        channel === "deleted"
          ? "CHANNEL_NOT_FOUND"
          : "CHANNEL_NOT_IN_COMMUNITY",
        false,
      );
    }
    const check = access.check(guildId, action.channelId);
    if (!check.ok) return failBeforeSend(check.errorCode, check.retryable);

    const running = await repository.markRunning(
      executionId,
      action.channelId,
      now(),
    );
    if (running.outcome === "lost") return "skipped";
    if (running.outcome === "rule_disabled") {
      // Re-enabling the rule the same day may continue.
      await repository.finish(
        executionId,
        "PENDING",
        { status: "FAILED", retryable: true, errorCode: "RULE_DISABLED" },
        now(),
      );
      logExecuted(rule, "FAILED", attemptsBefore, "RULE_DISABLED");
      return "failed";
    }

    let result: SendResult;
    try {
      result = await sender.send(action.channelId, action.content);
    } catch {
      // The adapter should classify; if it throws we know nothing.
      result = {
        ok: false,
        status: "UNCERTAIN",
        errorCode: "SEND_UNCONFIRMED",
        retryable: false,
      };
    }
    const completion: Completion = result.ok
      ? { status: "SUCCEEDED", retryable: false, messageId: result.messageId }
      : {
          status: result.status,
          retryable: result.retryable,
          errorCode: result.errorCode,
        };
    await repository.finish(executionId, "RUNNING", completion, now());
    logExecuted(
      rule,
      completion.status,
      running.attempts,
      completion.errorCode,
    );
    return result.ok
      ? "succeeded"
      : result.status === "UNCERTAIN"
        ? "uncertain"
        : "failed";
  };

  const evaluateRule = async (
    rule: RuleRow,
    guildId: string,
  ): Promise<Outcome> => {
    const trigger = messageThresholdTriggerSchema.safeParse(rule.triggerConfig);
    const action = sendChannelMessageActionSchema.safeParse(rule.actionConfig);
    if (!trigger.success || !action.success) {
      logger.warn("automation_rule_invalid", {
        ruleId: rule.id,
        communityId: rule.communityId,
      });
      return "invalid";
    }

    const at = now();
    const windowStart = startOfUtcDay(at);
    const staleBefore = new Date(at.getTime() - STALE_AFTER_MS);
    const key = executionKey(rule.id, windowStart);
    const existing = await repository.findExecution(key);
    const decision = decideExecution(existing, at);

    let executionId: string | null = null;
    switch (decision.kind) {
      case "skip":
        return "skipped";
      case "interrupt_running":
        if (
          existing &&
          (await repository.interruptStaleRunning(existing.id, staleBefore, at))
        ) {
          logExecuted(rule, "UNCERTAIN", existing.attempts, "INTERRUPTED");
          return "uncertain";
        }
        return "skipped";
      case "reclaim_failed":
        if (
          existing &&
          (await repository.reclaimFailed(existing.id, MAX_SEND_ATTEMPTS, at))
        ) {
          executionId = existing.id;
        }
        break;
      case "reclaim_pending":
        if (
          existing &&
          (await repository.reclaimStalePending(existing.id, staleBefore, at))
        ) {
          executionId = existing.id;
        }
        break;
      case "evaluate": {
        const count = await repository.countMessages(
          rule.communityId,
          windowStart,
          addUtcDays(windowStart, 1),
          trigger.data.channelId,
        );
        if (count < trigger.data.threshold) return "skipped";
        // Losing the insert race means another evaluator owns today's run.
        executionId = await repository.claim(
          {
            ruleId: rule.id,
            communityId: rule.communityId,
            key,
            windowStart,
            triggerCount: count,
            channelId: action.data.channelId,
          },
          at,
        );
      }
    }
    if (!executionId) return "skipped";
    return execute(
      rule,
      guildId,
      action.data,
      executionId,
      existing?.attempts ?? 0,
    );
  };

  const run = async (): Promise<RunSummary> => {
    const startedAt = now().getTime();
    const guildOf = new Map(
      deps.communities().map((c) => [c.communityId, c.guildId]),
    );
    const rules = await repository.listEnabledRules([...guildOf.keys()]);
    logger.info("automation_run_started", {
      communities: guildOf.size,
      rules: rules.length,
    });
    const summary: RunSummary = {
      communities: guildOf.size,
      rules: rules.length,
      succeeded: 0,
      failed: 0,
      uncertain: 0,
      errors: 0,
      durationMs: 0,
    };
    for (const rule of rules) {
      if (stopped) break;
      const guildId = guildOf.get(rule.communityId);
      if (!guildId) continue;
      try {
        const outcome = await evaluateRule(rule, guildId);
        if (outcome === "succeeded") summary.succeeded += 1;
        else if (outcome === "failed") summary.failed += 1;
        else if (outcome === "uncertain") summary.uncertain += 1;
      } catch (error) {
        summary.errors += 1;
        logger.error("automation_rule_failed", {
          ruleId: rule.id,
          communityId: rule.communityId,
          ...describeError(error),
        });
      }
    }
    summary.durationMs = now().getTime() - startedAt;
    logger.info("automation_run_finished", { ...summary });
    return summary;
  };

  const runOnce = (): Promise<RunSummary | null> => {
    if (stopped || inFlight) return Promise.resolve(null);
    const current = run()
      .catch((error: unknown) => {
        logger.error("automation_run_failed", describeError(error));
        return null;
      })
      .finally(() => {
        if (inFlight === current) inFlight = null;
      });
    inFlight = current;
    return current;
  };

  return {
    runOnce,
    start() {
      if (timer || stopped) return;
      void runOnce();
      timer = setInterval(() => void runOnce(), intervalMs);
      timer.unref?.();
    },
    async stop(timeoutMs = STOP_TIMEOUT_MS) {
      stopped = true;
      if (timer) clearInterval(timer);
      timer = undefined;
      const pending = inFlight;
      if (!pending) return;
      let timeout: ReturnType<typeof setTimeout> | undefined;
      const expired = new Promise<void>((resolve) => {
        timeout = setTimeout(() => {
          logger.warn("automation_stop_timeout", { timeoutMs });
          resolve();
        }, timeoutMs);
      });
      await Promise.race([pending.then(() => undefined), expired]);
      clearTimeout(timeout);
    },
  };
}
