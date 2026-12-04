import type { PrismaClient } from "@/generated/prisma/client";
import { auditEventData } from "@/lib/audit";
import {
  MODERATION_ERROR_MESSAGES,
  type ModerationAction,
  type ModerationErrorCode,
  type ModerationStatus,
} from "@/lib/moderation";

/**
 * Persistence for the moderation executor (Phase 7). Every state change is a
 * conditional single-statement UPDATE, so two executors (or an executor and
 * the web app) can never both win the same transition. A completion and its
 * audit event are written in ONE transaction: no outcome without its audit
 * row, no audit row without its outcome. Timestamps come from the caller's
 * clock. Raw Discord responses are never stored.
 */

export interface CaseRow {
  id: string;
  communityId: string;
  /** The guild of the case's OWN community (never another tenant's). */
  guildId: string;
  requestId: string;
  actionType: ModerationAction;
  targetDiscordId: string;
  reason: string;
  durationSeconds: number | null;
  status: ModerationStatus;
  attempts: number;
  timeoutUntil: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export type CaseRef = Pick<CaseRow, "id" | "communityId" | "actionType">;

export interface Completion {
  status: "SUCCEEDED" | "FAILED" | "UNCERTAIN";
  retryable: boolean;
  errorCode?: ModerationErrorCode;
  /** Short machine label for the audit event (never free text). */
  outcome: string;
  /** Display only; stored on the case, never logged. */
  targetUsername?: string;
  /** Only complete if the case has not been touched since (stale RUNNING). */
  staleBefore?: Date;
}

export interface RetryPolicy {
  maxAttempts: number;
  /** Retryable FAILED cases are picked up again only after this instant. */
  retryBefore: Date;
}

export interface ModerationRepository {
  /** PENDING (oldest first), then retryable FAILED that are due. */
  listCandidates(policy: RetryPolicy, limit: number): Promise<CaseRow[]>;
  /** RUNNING untouched since `staleBefore`: the process that ran it died. */
  listStaleRunning(staleBefore: Date, limit: number): Promise<CaseRow[]>;
  /** UNCERTAIN TIMEOUT/REMOVE cases never checked or resolved, in these guilds. */
  listUnverified(guildIds: string[], limit: number): Promise<CaseRow[]>;
  /** PENDING|FAILED -> RUNNING (attempts + 1). False = someone else won. */
  claim(
    id: string,
    from: "PENDING" | "FAILED",
    policy: RetryPolicy,
    at: Date,
  ): Promise<boolean>;
  /** Store the exact end sent to Discord, BEFORE the write. False = not RUNNING. */
  recordTimeoutUntil(id: string, until: Date, at: Date): Promise<boolean>;
  /** Conditional `from` -> final + audit event, one transaction. */
  complete(
    row: CaseRef,
    from: "PENDING" | "RUNNING" | "FAILED",
    completion: Completion,
    at: Date,
  ): Promise<boolean>;
  /** Read-only check of an UNCERTAIN case: applied -> SUCCEEDED; sets verifiedAt. */
  recordVerification(
    row: CaseRef,
    applied: boolean,
    outcome: string,
    at: Date,
  ): Promise<boolean>;
}

const SELECT = {
  id: true,
  communityId: true,
  requestId: true,
  actionType: true,
  targetDiscordId: true,
  reason: true,
  durationSeconds: true,
  status: true,
  attempts: true,
  timeoutUntil: true,
  createdAt: true,
  updatedAt: true,
  community: { select: { discordGuildId: true } },
} as const;

const toRow = ({
  community,
  ...rest
}: Omit<CaseRow, "guildId"> & {
  community: { discordGuildId: string };
}): CaseRow => ({ ...rest, guildId: community.discordGuildId });

const isUniqueViolation = (error: unknown) =>
  (error as { code?: unknown } | null)?.code === "P2002";

export function createPrismaModerationRepository(
  db: PrismaClient,
): ModerationRepository {
  const bot = (
    row: CaseRef,
    action: Parameters<typeof auditEventData>[0]["action"],
    metadata: Record<string, string | number | boolean | null>,
  ) =>
    auditEventData({
      communityId: row.communityId,
      actor: { type: "BOT" },
      action,
      entityType: "moderation_case",
      entityId: row.id,
      correlationId: row.id,
      metadata: { actionType: row.actionType, ...metadata },
    });

  return {
    async listCandidates(policy, limit) {
      const pending = await db.moderationCase.findMany({
        where: { status: "PENDING" },
        orderBy: { createdAt: "asc" },
        take: limit,
        select: SELECT,
      });
      const retry =
        pending.length < limit
          ? await db.moderationCase.findMany({
              where: {
                status: "FAILED",
                retryable: true,
                attempts: { lt: policy.maxAttempts },
                updatedAt: { lt: policy.retryBefore },
              },
              orderBy: { updatedAt: "asc" },
              take: limit - pending.length,
              select: SELECT,
            })
          : [];
      return [...pending, ...retry].map(toRow);
    },

    async listStaleRunning(staleBefore, limit) {
      const rows = await db.moderationCase.findMany({
        where: { status: "RUNNING", updatedAt: { lt: staleBefore } },
        orderBy: { updatedAt: "asc" },
        take: limit,
        select: SELECT,
      });
      return rows.map(toRow);
    },

    async listUnverified(guildIds, limit) {
      if (guildIds.length === 0) return [];
      const rows = await db.moderationCase.findMany({
        where: {
          status: "UNCERTAIN",
          verifiedAt: null,
          resolvedAt: null,
          actionType: { in: ["TIMEOUT", "TIMEOUT_REMOVE"] },
          community: { discordGuildId: { in: guildIds } },
        },
        orderBy: { updatedAt: "asc" },
        take: limit,
        select: SELECT,
      });
      return rows.map(toRow);
    },

    async claim(id, from, policy, at) {
      try {
        const { count } = await db.moderationCase.updateMany({
          where:
            from === "PENDING"
              ? { id, status: "PENDING" }
              : {
                  id,
                  status: "FAILED",
                  retryable: true,
                  attempts: { lt: policy.maxAttempts },
                  updatedAt: { lt: policy.retryBefore },
                },
          data: {
            status: "RUNNING",
            retryable: false,
            attempts: { increment: 1 },
            errorCode: null,
            errorMessage: null,
            completedAt: null,
            startedAt: at,
            updatedAt: at,
          },
        });
        return count === 1;
      } catch (error) {
        // A retry would become active next to a newer request for the same
        // member (partial unique index): it simply stays FAILED.
        if (isUniqueViolation(error)) return false;
        throw error;
      }
    },

    async recordTimeoutUntil(id, until, at) {
      const { count } = await db.moderationCase.updateMany({
        where: { id, status: "RUNNING" },
        data: { timeoutUntil: until, updatedAt: at },
      });
      return count === 1;
    },

    complete: (row, from, completion, at) =>
      db.$transaction(async (tx) => {
        const { count } = await tx.moderationCase.updateMany({
          where: {
            id: row.id,
            status: from,
            ...(completion.staleBefore
              ? { updatedAt: { lt: completion.staleBefore } }
              : {}),
          },
          data: {
            status: completion.status,
            retryable: completion.retryable,
            errorCode: completion.errorCode ?? null,
            errorMessage: completion.errorCode
              ? MODERATION_ERROR_MESSAGES[completion.errorCode]
              : null,
            completedAt: at,
            updatedAt: at,
            ...(completion.targetUsername
              ? { targetUsername: completion.targetUsername }
              : {}),
          },
        });
        if (count !== 1) return false;
        await tx.auditEvent.create({
          data: bot(
            row,
            completion.status === "SUCCEEDED"
              ? "moderation.case.succeeded"
              : completion.status === "FAILED"
                ? "moderation.case.failed"
                : "moderation.case.uncertain",
            {
              errorCode: completion.errorCode ?? null,
              outcome: completion.outcome,
            },
          ),
        });
        return true;
      }),

    recordVerification: (row, applied, outcome, at) =>
      db.$transaction(async (tx) => {
        const { count } = await tx.moderationCase.updateMany({
          where: {
            id: row.id,
            status: "UNCERTAIN",
            verifiedAt: null,
            resolvedAt: null,
          },
          data: {
            verifiedAt: at,
            updatedAt: at,
            ...(applied
              ? {
                  status: "SUCCEEDED",
                  retryable: false,
                  errorCode: null,
                  errorMessage: null,
                }
              : {}),
          },
        });
        if (count !== 1) return false;
        await tx.auditEvent.create({
          data: bot(row, "moderation.case.verified", { applied, outcome }),
        });
        return true;
      }),
  };
}
