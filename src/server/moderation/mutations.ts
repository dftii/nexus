import "server-only";

import type { ZodError } from "zod";
import type { AuditAction } from "@/lib/audit";
import { moderationRequestSchema, reasonSchema } from "@/lib/moderation";
import { getActiveCommunity, type UserCommunity } from "@/server/communities";
import { getDb } from "@/server/db";
import { recordAudit, userActor } from "@/server/audit";
import { canManageModeration } from "./access";
import type {
  CreateCaseResult,
  ModerationErrorKind,
  ModerationFailure,
  ModerationResult,
  ResolveChoice,
} from "./types";

/**
 * Every mutation resolves the community from the session (never from the
 * caller), requires OWNER or ADMIN, and filters every row by that community id,
 * so another community's case id is simply "not found". Nothing here talks to
 * Discord: the bot executes the PENDING cases. Each change and its audit event
 * commit in one transaction.
 */

const fail = (
  code: ModerationErrorKind,
  fieldErrors?: Record<string, string>,
): ModerationFailure => ({
  status: "error",
  code,
  ...(fieldErrors ? { fieldErrors } : {}),
});

type Authorized =
  | { community: UserCommunity; error?: undefined }
  | { error: ModerationFailure };

async function authorize(userId: string): Promise<Authorized> {
  const community = await getActiveCommunity(userId);
  if (!community) return { error: fail("no_community") };
  if (!canManageModeration(community.role)) return { error: fail("forbidden") };
  return { community };
}

function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    (error as { code?: unknown }).code === "P2002"
  );
}

function fieldErrors(error: ZodError): Record<string, string> {
  const out: Record<string, string> = {};
  for (const issue of error.issues) {
    out[issue.path.join(".") || "form"] ??= issue.message;
  }
  return out;
}

const REQUESTED: Record<string, AuditAction> = {
  WARN: "moderation.warn.requested",
  TIMEOUT: "moderation.timeout.requested",
  TIMEOUT_REMOVE: "moderation.timeout_remove.requested",
};

/**
 * Queue a warning, timeout or timeout removal. The case (PENDING) and its
 * `*.requested` audit event are written in one transaction. Submitting the
 * same `requestId` again returns the same case instead of a second one; a
 * second in-flight timeout/removal for the same member is refused by a unique
 * index ("in_progress").
 */
export async function createCase(
  userId: string,
  input: unknown,
): Promise<CreateCaseResult> {
  try {
    const auth = await authorize(userId);
    if (auth.error) return auth.error;
    const communityId = auth.community.id;

    const parsed = moderationRequestSchema.safeParse(input);
    if (!parsed.success) return fail("invalid", fieldErrors(parsed.error));
    const request = parsed.data;
    const durationSeconds =
      request.actionType === "TIMEOUT" ? request.durationSeconds : null;

    const db = getDb();
    try {
      const created = await db.$transaction(async (tx) => {
        const actor = await userActor(userId, tx);
        const row = await tx.moderationCase.create({
          data: {
            communityId,
            requestId: request.requestId,
            actionType: request.actionType,
            targetDiscordId: request.targetDiscordId,
            reason: request.reason,
            durationSeconds,
            moderatorId: userId,
            moderatorDiscordId: actor.discordId,
            moderatorName: actor.name,
          },
          select: { id: true },
        });
        await recordAudit(
          {
            communityId,
            actor,
            action: REQUESTED[request.actionType]!,
            entityType: "moderation_case",
            entityId: row.id,
            correlationId: row.id,
            metadata: {
              actionType: request.actionType,
              targetDiscordId: request.targetDiscordId,
              durationSeconds,
              reason: request.reason,
            },
          },
          tx,
        );
        return row;
      });
      return { status: "ok", caseId: created.id };
    } catch (error) {
      if (!isUniqueViolation(error)) throw error;
      // Same form submitted twice: hand back the case the first one made.
      const existing = await db.moderationCase.findFirst({
        where: { communityId, requestId: request.requestId },
        select: { id: true },
      });
      return existing
        ? { status: "ok", caseId: existing.id }
        : fail("in_progress");
    }
  } catch {
    return fail("db_error");
  }
}

/**
 * A moderator's decision on an UNCERTAIN case (the bot never re-executes
 * those): "applied" -> SUCCEEDED, "not_applied" -> FAILED (not retryable).
 * Conditional, so two moderators cannot both decide.
 */
export async function resolveCase(
  userId: string,
  caseId: string,
  choice: ResolveChoice,
  now = new Date(),
): Promise<ModerationResult> {
  try {
    const auth = await authorize(userId);
    if (auth.error) return auth.error;
    const communityId = auth.community.id;
    const db = getDb();

    const row = await db.moderationCase.findFirst({
      where: { id: caseId, communityId },
      select: { status: true, resolvedAt: true, actionType: true },
    });
    if (!row) return fail("not_found");
    if (row.status !== "UNCERTAIN" || row.resolvedAt) {
      return fail("already_resolved");
    }

    return await db.$transaction(async (tx) => {
      const { count } = await tx.moderationCase.updateMany({
        where: {
          id: caseId,
          communityId,
          status: "UNCERTAIN",
          resolvedAt: null,
        },
        data: {
          status: choice === "applied" ? "SUCCEEDED" : "FAILED",
          retryable: false,
          resolvedAt: now,
          resolvedById: userId,
        },
      });
      if (count === 0) return fail("already_resolved");
      await recordAudit(
        {
          communityId,
          actor: await userActor(userId, tx),
          action: "moderation.case.resolved",
          entityType: "moderation_case",
          entityId: caseId,
          correlationId: caseId,
          metadata: { choice, actionType: row.actionType },
        },
        tx,
      );
      return { status: "ok" } as const;
    });
  } catch {
    return fail("db_error");
  }
}

/** A correction note on any case: an audit event only; the case is never edited. */
export async function addCorrection(
  userId: string,
  caseId: string,
  note: unknown,
): Promise<ModerationResult> {
  try {
    const auth = await authorize(userId);
    if (auth.error) return auth.error;
    const communityId = auth.community.id;

    const parsed = reasonSchema.safeParse(note);
    if (!parsed.success)
      return fail("invalid", { note: parsed.error.issues[0]!.message });

    const db = getDb();
    const row = await db.moderationCase.findFirst({
      where: { id: caseId, communityId },
      select: { actionType: true },
    });
    if (!row) return fail("not_found");

    await db.$transaction(async (tx) =>
      recordAudit(
        {
          communityId,
          actor: await userActor(userId, tx),
          action: "moderation.case.corrected",
          entityType: "moderation_case",
          entityId: caseId,
          correlationId: caseId,
          metadata: { note: parsed.data, actionType: row.actionType },
        },
        tx,
      ),
    );
    return { status: "ok" };
  } catch {
    return fail("db_error");
  }
}
