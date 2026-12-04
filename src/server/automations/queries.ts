import "server-only";

import type { Prisma } from "@/generated/prisma/client";
import {
  messageThresholdTriggerSchema,
  sendChannelMessageActionSchema,
} from "@/lib/automations";
import { getDb } from "@/server/db";
import type {
  AutomationsOverview,
  ChannelOption,
  ExecutionView,
  RuleFormData,
  RuleView,
} from "./types";

export const EXECUTION_HISTORY_LIMIT = 50;

const executionSelect = {
  id: true,
  ruleId: true,
  status: true,
  windowStart: true,
  triggerCount: true,
  attempts: true,
  retryable: true,
  discordChannelId: true,
  discordMessageId: true,
  errorCode: true,
  resolvedAt: true,
  createdAt: true,
  rule: { select: { name: true } },
} satisfies Prisma.AutomationExecutionSelect;

type ExecutionRow = Prisma.AutomationExecutionGetPayload<{
  select: typeof executionSelect;
}>;

function toExecution(row: ExecutionRow): ExecutionView {
  return {
    id: row.id,
    ruleId: row.ruleId,
    ruleName: row.rule.name,
    status: row.status,
    windowStart: row.windowStart,
    triggerCount: row.triggerCount,
    attempts: row.attempts,
    retryable: row.retryable,
    channelId: row.discordChannelId,
    messageId: row.discordMessageId,
    errorCode: row.errorCode,
    resolvedAt: row.resolvedAt,
    createdAt: row.createdAt,
  };
}

const ruleSelect = {
  id: true,
  name: true,
  enabled: true,
  triggerConfig: true,
  actionConfig: true,
} satisfies Prisma.AutomationRuleSelect;

type RuleRow = Prisma.AutomationRuleGetPayload<{ select: typeof ruleSelect }>;

/** The stored JSON is re-validated on read, like the bot does. */
function toRule(row: RuleRow, lastExecution: ExecutionView | null): RuleView {
  const trigger = messageThresholdTriggerSchema.safeParse(row.triggerConfig);
  const action = sendChannelMessageActionSchema.safeParse(row.actionConfig);
  return {
    id: row.id,
    name: row.name,
    enabled: row.enabled,
    config:
      trigger.success && action.success
        ? { trigger: trigger.data, action: action.data }
        : null,
    lastExecution,
  };
}

export async function listChannels(
  communityId: string,
): Promise<ChannelOption[]> {
  const rows = await getDb().discordChannel.findMany({
    where: { communityId },
    select: {
      discordChannelId: true,
      name: true,
      type: true,
      botCanSend: true,
      deletedAt: true,
    },
    orderBy: { name: "asc" },
  });
  return rows.map((c) => ({
    id: c.discordChannelId,
    name: c.name,
    type: c.type,
    botCanSend: c.botCanSend,
    deleted: c.deletedAt !== null,
  }));
}

/** Rules, the latest executions and the channels of ONE community. */
export async function loadOverview(
  communityId: string,
): Promise<AutomationsOverview> {
  const db = getDb();
  const [rules, executions, lastPerRule, channels] = await Promise.all([
    db.automationRule.findMany({
      where: { communityId },
      select: ruleSelect,
      orderBy: { createdAt: "asc" },
    }),
    db.automationExecution.findMany({
      where: { communityId },
      select: executionSelect,
      orderBy: { createdAt: "desc" },
      take: EXECUTION_HISTORY_LIMIT,
    }),
    db.automationExecution.findMany({
      where: { communityId },
      select: executionSelect,
      orderBy: [{ ruleId: "asc" }, { createdAt: "desc" }],
      distinct: ["ruleId"],
    }),
    listChannels(communityId),
  ]);
  const last = new Map(lastPerRule.map((e) => [e.ruleId, toExecution(e)]));
  return {
    rules: rules.map((r) => toRule(r, last.get(r.id) ?? null)),
    executions: executions.map(toExecution),
    channels,
  };
}

/** One rule of this community (null for any other id) plus its live channels. */
export async function loadRuleForm(
  communityId: string,
  ruleId: string | null,
): Promise<RuleFormData> {
  const [row, channels] = await Promise.all([
    ruleId
      ? getDb().automationRule.findFirst({
          where: { id: ruleId, communityId },
          select: ruleSelect,
        })
      : null,
    listChannels(communityId),
  ]);
  return {
    rule: row ? toRule(row, null) : null,
    channels: channels.filter((c) => !c.deleted),
  };
}
