import "server-only";

import type { ZodError } from "zod";
import type { Prisma } from "@/generated/prisma/client";
import {
  MAX_RULES_PER_COMMUNITY,
  MAX_SEND_ATTEMPTS,
  ruleInputSchema,
  SENDABLE_CHANNEL_TYPES,
} from "@/lib/automations";
import { startOfUtcDay } from "@/lib/utc-day";
import { recordAudit, userActor } from "@/server/audit";
import { getActiveCommunity, type UserCommunity } from "@/server/communities";
import { getDb } from "@/server/db";
import { canManageAutomations } from "./access";
import type {
  AutomationErrorCode,
  AutomationResult,
  ResolveChoice,
} from "./types";

/**
 * Every mutation resolves the community from the session (never from the
 * caller), requires OWNER or ADMIN, and filters every row by that community
 * id, so another community's rule or execution id is simply "not found".
 * Nothing here sends to Discord: the bot does, from the stored rules.
 */

const fail = (
  code: AutomationErrorCode,
  fieldErrors?: Record<string, string>,
): AutomationResult => ({
  status: "error",
  code,
  ...(fieldErrors ? { fieldErrors } : {}),
});
const OK: AutomationResult = { status: "ok" };

type Authorized =
  { community: UserCommunity; error?: undefined } | { error: AutomationResult };

async function authorize(userId: string): Promise<Authorized> {
  const community = await getActiveCommunity(userId);
  if (!community) return { error: fail("no_community") };
  if (!canManageAutomations(community.role)) {
    return { error: fail("forbidden") };
  }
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
    out[issue.path.join(".")] ??= issue.message;
  }
  return out;
}

/**
 * Create (`ruleId` null) or update a rule from untrusted `input`: validated
 * with the same schema as the form, then both channel ids are checked against
 * this community's live `discord_channels`.
 */
export async function saveRule(
  userId: string,
  ruleId: string | null,
  input: unknown,
): Promise<AutomationResult> {
  try {
    const auth = await authorize(userId);
    if (auth.error) return auth.error;
    const communityId = auth.community.id;

    const parsed = ruleInputSchema.safeParse(input);
    if (!parsed.success) return fail("invalid", fieldErrors(parsed.error));
    const { name, enabled, trigger, action } = parsed.data;

    const db = getDb();
    const wanted = [action.channelId, trigger.channelId].filter(
      (id): id is string => id !== null,
    );
    const channels = await db.discordChannel.findMany({
      where: {
        communityId,
        deletedAt: null,
        discordChannelId: { in: wanted },
      },
      select: { discordChannelId: true, type: true },
    });
    const types = new Map(channels.map((c) => [c.discordChannelId, c.type]));
    const target = types.get(action.channelId);
    if (target === undefined) {
      return fail("channel_unknown", {
        "action.channelId": "Pick a channel from the list",
      });
    }
    if (!SENDABLE_CHANNEL_TYPES.has(target)) {
      return fail("channel_not_sendable", {
        "action.channelId": "The bot can only post in text channels",
      });
    }
    if (trigger.channelId !== null && !types.has(trigger.channelId)) {
      return fail("channel_unknown", {
        "trigger.channelId": "Pick a channel from the list",
      });
    }

    const data = {
      name,
      enabled,
      triggerType: "MESSAGE_THRESHOLD" as const,
      triggerConfig: trigger,
      actionType: "SEND_CHANNEL_MESSAGE" as const,
      actionConfig: action,
    };
    // The rule write and its audit event commit together or not at all. The
    // metadata never carries the message text.
    return await db.$transaction(async (tx) => {
      let entityId: string;
      if (ruleId === null) {
        // shortcut: count-then-create can overshoot the cap by a request or two
        // under a race; it is a guard rail, not a quota. Upgrade if it matters.
        const count = await tx.automationRule.count({ where: { communityId } });
        if (count >= MAX_RULES_PER_COMMUNITY) return fail("limit_reached");
        const created = await tx.automationRule.create({
          data: { ...data, communityId, createdById: userId },
          select: { id: true },
        });
        entityId = created.id;
      } else {
        const { count } = await tx.automationRule.updateMany({
          where: { id: ruleId, communityId },
          data,
        });
        if (count === 0) return fail("not_found");
        entityId = ruleId;
      }
      await recordAudit(
        {
          communityId,
          actor: await userActor(userId, tx),
          action:
            ruleId === null
              ? "automation.rule.created"
              : "automation.rule.updated",
          entityType: "automation_rule",
          entityId,
          metadata: {
            name,
            enabled,
            threshold: trigger.threshold,
            triggerChannelId: trigger.channelId,
            actionChannelId: action.channelId,
          },
        },
        tx,
      );
      return OK;
    });
  } catch (error) {
    // The unique (community, name) index also rejects a double submit.
    return isUniqueViolation(error)
      ? fail("duplicate_name", { name: "A rule with this name already exists" })
      : fail("db_error");
  }
}

export async function setRuleEnabled(
  userId: string,
  ruleId: string,
  enabled: boolean,
): Promise<AutomationResult> {
  try {
    const auth = await authorize(userId);
    if (auth.error) return auth.error;
    const communityId = auth.community.id;
    return await getDb().$transaction(async (tx) => {
      const { count } = await tx.automationRule.updateMany({
        where: { id: ruleId, communityId },
        data: { enabled },
      });
      if (count === 0) return fail("not_found");
      const rule = await tx.automationRule.findFirst({
        where: { id: ruleId, communityId },
        select: { name: true },
      });
      await recordAudit(
        {
          communityId,
          actor: await userActor(userId, tx),
          action: enabled
            ? "automation.rule.enabled"
            : "automation.rule.disabled",
          entityType: "automation_rule",
          entityId: ruleId,
          metadata: { name: rule?.name ?? null, enabled },
        },
        tx,
      );
      return OK;
    });
  } catch {
    return fail("db_error");
  }
}

/** Deletes the rule and, by cascade, its executions. */
export async function deleteRule(
  userId: string,
  ruleId: string,
): Promise<AutomationResult> {
  try {
    const auth = await authorize(userId);
    if (auth.error) return auth.error;
    const communityId = auth.community.id;
    return await getDb().$transaction(async (tx) => {
      const rule = await tx.automationRule.findFirst({
        where: { id: ruleId, communityId },
        select: { name: true, enabled: true },
      });
      const { count } = await tx.automationRule.deleteMany({
        where: { id: ruleId, communityId },
      });
      if (count === 0) return fail("not_found");
      await recordAudit(
        {
          communityId,
          actor: await userActor(userId, tx),
          action: "automation.rule.deleted",
          entityType: "automation_rule",
          entityId: ruleId,
          metadata: {
            name: rule?.name ?? null,
            enabled: rule?.enabled ?? null,
          },
        },
        tx,
      );
      return OK;
    });
  } catch {
    return fail("db_error");
  }
}

/**
 * An administrator's decision on an UNCERTAIN execution (the bot never retries
 * those): "sent" records that the message did arrive; "retry" lets the bot try
 * again, but only inside the execution's own UTC day and attempt budget (the
 * rule fires at most once per day). After that day a retry would post a stale
 * message, so the execution is only marked as reviewed.
 */
export async function resolveExecution(
  userId: string,
  executionId: string,
  choice: ResolveChoice,
  now = new Date(),
): Promise<AutomationResult> {
  try {
    const auth = await authorize(userId);
    if (auth.error) return auth.error;
    const communityId = auth.community.id;
    const db = getDb();

    const row = await db.automationExecution.findFirst({
      where: { id: executionId, communityId },
      select: {
        status: true,
        resolvedAt: true,
        windowStart: true,
        attempts: true,
        ruleId: true,
      },
    });
    if (!row) return fail("not_found");
    if (row.status !== "UNCERTAIN" || row.resolvedAt) {
      return fail("already_resolved");
    }

    const decision = { resolvedAt: now, resolvedById: userId };
    let data: Prisma.AutomationExecutionUpdateManyMutationInput = decision;
    let outcome = "reviewed_only";
    if (choice === "sent") {
      data = { ...decision, status: "SUCCEEDED" };
      outcome = "marked_sent";
    } else if (row.windowStart.getTime() === startOfUtcDay(now).getTime()) {
      if (row.attempts >= MAX_SEND_ATTEMPTS) return fail("cannot_retry");
      data = { ...decision, status: "FAILED", retryable: true };
      outcome = "retry_allowed";
    }
    return await db.$transaction(async (tx) => {
      // Conditional, so two administrators cannot both decide.
      const { count } = await tx.automationExecution.updateMany({
        where: {
          id: executionId,
          communityId,
          status: "UNCERTAIN",
          resolvedAt: null,
        },
        data,
      });
      if (count === 0) return fail("already_resolved");
      await recordAudit(
        {
          communityId,
          actor: await userActor(userId, tx),
          action: "automation.execution.resolved",
          entityType: "automation_execution",
          entityId: executionId,
          metadata: { choice, outcome, ruleId: row.ruleId },
        },
        tx,
      );
      return OK;
    });
  } catch {
    return fail("db_error");
  }
}
