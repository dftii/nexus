import { randomUUID } from "node:crypto";
import type { PrismaClient } from "@/generated/prisma/client";
import {
  EXECUTION_ERROR_MESSAGES,
  type ExecutionErrorCode,
} from "@/lib/automations";

/**
 * Persistence for the automation evaluator (Phase 5). Every state change is a
 * conditional single-statement UPDATE/INSERT, so two evaluators (or an
 * evaluator and the web app) can never both win the same transition. All
 * timestamps come from the caller's clock. No message content is stored here.
 */

export type ExecutionStatus =
  "PENDING" | "RUNNING" | "SUCCEEDED" | "FAILED" | "UNCERTAIN";

export interface RuleRow {
  id: string;
  communityId: string;
  /** Raw JSON: re-validated by the evaluator, never trusted. */
  triggerConfig: unknown;
  actionConfig: unknown;
}

export interface ExecutionRow {
  id: string;
  status: ExecutionStatus;
  attempts: number;
  retryable: boolean;
  updatedAt: Date;
}

export interface ClaimInput {
  ruleId: string;
  communityId: string;
  key: string;
  windowStart: Date;
  triggerCount: number;
  channelId: string;
}

export interface Completion {
  status: "SUCCEEDED" | "FAILED" | "UNCERTAIN";
  retryable: boolean;
  messageId?: string;
  errorCode?: ExecutionErrorCode;
  /** A failure before sending still uses up one of the bounded tries. */
  countAttempt?: boolean;
}

export type MarkRunning =
  | { outcome: "running"; attempts: number }
  | { outcome: "rule_disabled" }
  /** Someone else changed the execution first. */
  | { outcome: "lost" };

export interface AutomationRepository {
  /** Enabled rules of the given communities only. */
  listEnabledRules(communityIds: string[]): Promise<RuleRow[]>;
  findExecution(key: string): Promise<ExecutionRow | null>;
  /** Recorded messages in [from, to), optionally in one channel. */
  countMessages(
    communityId: string,
    from: Date,
    to: Date,
    channelId: string | null,
  ): Promise<number>;
  /** Is the channel a live channel of this community (not another's)? */
  channelState(
    communityId: string,
    channelId: string,
  ): Promise<"active" | "deleted" | "foreign">;
  /** Create the day's PENDING execution. Null = it already exists. */
  claim(input: ClaimInput, at: Date): Promise<string | null>;
  reclaimFailed(id: string, maxAttempts: number, at: Date): Promise<boolean>;
  reclaimStalePending(
    id: string,
    staleBefore: Date,
    at: Date,
  ): Promise<boolean>;
  /** Stale RUNNING -> UNCERTAIN (a crash mid-send may have posted). */
  interruptStaleRunning(
    id: string,
    staleBefore: Date,
    at: Date,
  ): Promise<boolean>;
  /** PENDING -> RUNNING, only while the rule is still enabled. */
  markRunning(id: string, channelId: string, at: Date): Promise<MarkRunning>;
  finish(
    id: string,
    from: "PENDING" | "RUNNING",
    completion: Completion,
    at: Date,
  ): Promise<boolean>;
}

export function createPrismaAutomationRepository(
  db: PrismaClient,
): AutomationRepository {
  return {
    async listEnabledRules(communityIds) {
      if (communityIds.length === 0) return [];
      return db.automationRule.findMany({
        where: { enabled: true, communityId: { in: communityIds } },
        select: {
          id: true,
          communityId: true,
          triggerConfig: true,
          actionConfig: true,
        },
        orderBy: { createdAt: "asc" },
      });
    },

    findExecution: (key) =>
      db.automationExecution.findUnique({
        where: { idempotencyKey: key },
        select: {
          id: true,
          status: true,
          attempts: true,
          retryable: true,
          updatedAt: true,
        },
      }),

    countMessages: (communityId, from, to, channelId) =>
      db.messageEvent.count({
        where: {
          communityId,
          occurredAt: { gte: from, lt: to },
          ...(channelId ? { discordChannelId: channelId } : {}),
        },
      }),

    async channelState(communityId, channelId) {
      const row = await db.discordChannel.findUnique({
        where: { discordChannelId: channelId },
        select: { communityId: true, deletedAt: true },
      });
      if (!row || row.communityId !== communityId) return "foreign";
      return row.deletedAt ? "deleted" : "active";
    },

    async claim(input, at) {
      const atIso = at.toISOString();
      const rows = await db.$queryRaw<Array<{ id: string }>>`
        INSERT INTO automation_executions
          (id, rule_id, community_id, idempotency_key, window_start, status,
           attempts, retryable, trigger_count, discord_channel_id, created_at, updated_at)
        VALUES
          (${randomUUID()}, ${input.ruleId}, ${input.communityId}, ${input.key},
           ${input.windowStart.toISOString()}::timestamp, 'PENDING', 0, false,
           ${input.triggerCount}, ${input.channelId},
           ${atIso}::timestamp, ${atIso}::timestamp)
        ON CONFLICT (idempotency_key) DO NOTHING
        RETURNING id`;
      return rows[0]?.id ?? null;
    },

    async reclaimFailed(id, maxAttempts, at) {
      const { count } = await db.automationExecution.updateMany({
        where: {
          id,
          status: "FAILED",
          retryable: true,
          attempts: { lt: maxAttempts },
        },
        data: { status: "PENDING", updatedAt: at },
      });
      return count === 1;
    },

    async reclaimStalePending(id, staleBefore, at) {
      const { count } = await db.automationExecution.updateMany({
        where: { id, status: "PENDING", updatedAt: { lt: staleBefore } },
        data: { updatedAt: at },
      });
      return count === 1;
    },

    async interruptStaleRunning(id, staleBefore, at) {
      const { count } = await db.automationExecution.updateMany({
        where: { id, status: "RUNNING", updatedAt: { lt: staleBefore } },
        data: {
          status: "UNCERTAIN",
          retryable: false,
          errorCode: "INTERRUPTED",
          errorMessage: EXECUTION_ERROR_MESSAGES.INTERRUPTED,
          completedAt: at,
          updatedAt: at,
        },
      });
      return count === 1;
    },

    async markRunning(id, channelId, at) {
      const atIso = at.toISOString();
      // The EXISTS makes "still enabled" part of the same statement as the
      // transition: a rule paused after the claim never reaches the send.
      const rows = await db.$queryRaw<Array<{ attempts: number }>>`
        UPDATE automation_executions e
        SET status = 'RUNNING', attempts = e.attempts + 1,
            discord_channel_id = ${channelId},
            started_at = ${atIso}::timestamp, updated_at = ${atIso}::timestamp
        WHERE e.id = ${id} AND e.status = 'PENDING'
          AND EXISTS (SELECT 1 FROM automation_rules r WHERE r.id = e.rule_id AND r.enabled)
        RETURNING e.attempts`;
      if (rows[0]) return { outcome: "running", attempts: rows[0].attempts };
      const pending = await db.automationExecution.findFirst({
        where: { id, status: "PENDING" },
        select: { rule: { select: { enabled: true } } },
      });
      return pending && !pending.rule.enabled
        ? { outcome: "rule_disabled" }
        : { outcome: "lost" };
    },

    async finish(id, from, completion, at) {
      const { count } = await db.automationExecution.updateMany({
        where: { id, status: from },
        data: {
          status: completion.status,
          retryable: completion.retryable,
          discordMessageId: completion.messageId ?? null,
          errorCode: completion.errorCode ?? null,
          errorMessage: completion.errorCode
            ? EXECUTION_ERROR_MESSAGES[completion.errorCode]
            : null,
          completedAt: at,
          updatedAt: at,
          ...(completion.countAttempt ? { attempts: { increment: 1 } } : {}),
        },
      });
      return count === 1;
    },
  };
}
