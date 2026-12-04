import "server-only";

import type { Prisma } from "@/generated/prisma/client";
import {
  MODERATION_ERROR_MESSAGES,
  type ModerationErrorCode,
} from "@/lib/moderation";
import {
  MODERATION_PAGE_SIZE,
  type CaseFilters,
} from "@/lib/moderation-params";
import { addUtcDays, DAY_MS, parseUtcDayKey } from "@/lib/utc-day";
import { getDb } from "@/server/db";
import type {
  ActiveTimeout,
  AuditEventView,
  CaseDetail,
  CaseView,
  ModerationOverview,
  ModerationStats,
} from "./types";

export const PREVIOUS_CASES_LIMIT = 10;
export const CASE_EVENTS_LIMIT = 100;
/** Cap on timeouts inspected for the "active" list. */
const ACTIVE_TIMEOUT_SCAN = 200;
const ACTIVE_TIMEOUT_LIST = 10;

const caseSelect = {
  id: true,
  actionType: true,
  status: true,
  targetDiscordId: true,
  targetUsername: true,
  reason: true,
  durationSeconds: true,
  moderatorName: true,
  moderatorDiscordId: true,
  attempts: true,
  retryable: true,
  errorCode: true,
  timeoutUntil: true,
  verifiedAt: true,
  resolvedAt: true,
  createdAt: true,
  completedAt: true,
} satisfies Prisma.ModerationCaseSelect;

type CaseRow = Prisma.ModerationCaseGetPayload<{ select: typeof caseSelect }>;

/** Same order everywhere: newest first, id as the tie-break. */
const NEWEST_FIRST = [
  { createdAt: "desc" },
  { id: "desc" },
] satisfies Prisma.ModerationCaseOrderByWithRelationInput[];

function toCase(row: CaseRow): CaseView {
  const { errorCode } = row;
  return {
    ...row,
    safeError: errorCode
      ? errorCode in MODERATION_ERROR_MESSAGES
        ? MODERATION_ERROR_MESSAGES[errorCode as ModerationErrorCode]
        : "The action did not complete."
      : null,
  };
}

/** Prisma passes `contains` to LIKE unescaped: make % and _ literal. */
const escapeLike = (value: string) => value.replace(/[\\%_]/g, "\\$&");

function filterWhere(
  communityId: string,
  f: CaseFilters,
): Prisma.ModerationCaseWhereInput {
  const where: Prisma.ModerationCaseWhereInput = { communityId };
  if (f.q) {
    where.OR = [
      { targetDiscordId: { contains: escapeLike(f.q) } },
      { targetUsername: { contains: escapeLike(f.q), mode: "insensitive" } },
    ];
  }
  if (f.action) where.actionType = f.action;
  if (f.status) where.status = f.status;
  if (f.from || f.to) {
    where.createdAt = {
      ...(f.from ? { gte: parseUtcDayKey(f.from) } : {}),
      ...(f.to ? { lt: addUtcDays(parseUtcDayKey(f.to), 1) } : {}),
    };
  }
  return where;
}

/**
 * Confirmed timeouts that are still in force: SUCCEEDED, `timeoutUntil` in the
 * future, and no later SUCCEEDED removal for the same member. One row per member.
 * shortcut: looks at the 200 latest candidates; more concurrent timeouts than
 * that is not a realistic community.
 */
async function loadActiveTimeouts(
  communityId: string,
  now: Date,
): Promise<ActiveTimeout[]> {
  const db = getDb();
  const timeouts = await db.moderationCase.findMany({
    where: {
      communityId,
      actionType: "TIMEOUT",
      status: "SUCCEEDED",
      timeoutUntil: { gt: now },
    },
    select: {
      id: true,
      targetDiscordId: true,
      targetUsername: true,
      timeoutUntil: true,
      createdAt: true,
    },
    orderBy: NEWEST_FIRST,
    take: ACTIVE_TIMEOUT_SCAN,
  });
  if (timeouts.length === 0) return [];
  const removals = await db.moderationCase.findMany({
    where: {
      communityId,
      actionType: "TIMEOUT_REMOVE",
      status: "SUCCEEDED",
      targetDiscordId: {
        in: [...new Set(timeouts.map((t) => t.targetDiscordId))],
      },
      createdAt: {
        gte: timeouts.reduce(
          (min, t) => (t.createdAt < min ? t.createdAt : min),
          timeouts[0]!.createdAt,
        ),
      },
    },
    select: { targetDiscordId: true, createdAt: true },
  });
  const lastRemoval = new Map<string, Date>();
  for (const r of removals) {
    const seen = lastRemoval.get(r.targetDiscordId);
    if (!seen || r.createdAt > seen)
      lastRemoval.set(r.targetDiscordId, r.createdAt);
  }
  const seen = new Set<string>();
  const active: ActiveTimeout[] = [];
  for (const t of timeouts) {
    if (seen.has(t.targetDiscordId)) continue; // newest timeout per member decides
    seen.add(t.targetDiscordId);
    const removed = lastRemoval.get(t.targetDiscordId);
    if (removed && removed > t.createdAt) continue;
    active.push({
      caseId: t.id,
      targetDiscordId: t.targetDiscordId,
      targetUsername: t.targetUsername,
      until: t.timeoutUntil!,
    });
  }
  return active;
}

async function loadStats(
  communityId: string,
  now: Date,
): Promise<ModerationStats> {
  const db = getDb();
  const weekAgo = new Date(now.getTime() - 7 * DAY_MS);
  const [
    totalCases,
    warningsLast7Days,
    activeTimeouts,
    inProgress,
    uncertain,
    failed,
  ] = await Promise.all([
    db.moderationCase.count({ where: { communityId } }),
    db.moderationCase.count({
      where: {
        communityId,
        actionType: "WARN",
        status: "SUCCEEDED",
        createdAt: { gte: weekAgo },
      },
    }),
    loadActiveTimeouts(communityId, now),
    db.moderationCase.count({
      where: { communityId, status: { in: ["PENDING", "RUNNING"] } },
    }),
    db.moderationCase.count({
      where: { communityId, status: "UNCERTAIN", resolvedAt: null },
    }),
    db.moderationCase.count({
      where: { communityId, status: "FAILED", createdAt: { gte: weekAgo } },
    }),
  ]);
  return {
    totalCases,
    warningsLast7Days,
    activeTimeouts,
    inProgress,
    needsAttention: uncertain + failed,
  };
}

/** Stats and one page of cases of ONE community. */
export async function loadOverview(
  communityId: string,
  filters: CaseFilters,
  canManage: boolean,
  now: Date,
): Promise<ModerationOverview> {
  const db = getDb();
  const where = filterWhere(communityId, filters);
  const [stats, total, rows] = await Promise.all([
    loadStats(communityId, now),
    db.moderationCase.count({ where }),
    db.moderationCase.findMany({
      where,
      select: caseSelect,
      orderBy: NEWEST_FIRST,
      skip: (filters.page - 1) * MODERATION_PAGE_SIZE,
      take: MODERATION_PAGE_SIZE + 1, // the extra row only says "there is a next page"
    }),
  ]);
  return {
    canManage,
    stats: {
      ...stats,
      activeTimeouts: stats.activeTimeouts.slice(0, ACTIVE_TIMEOUT_LIST),
    },
    filters,
    total,
    cases: rows.slice(0, MODERATION_PAGE_SIZE).map(toCase),
    hasNextPage: rows.length > MODERATION_PAGE_SIZE,
  };
}

const scalar = <T extends string | boolean>(
  value: unknown,
  type: "string" | "boolean",
): T | null => (typeof value === type ? (value as T) : null);

function toEvent(row: {
  id: string;
  action: string;
  actorType: "USER" | "BOT";
  actorName: string | null;
  metadata: Prisma.JsonValue;
  createdAt: Date;
}): AuditEventView {
  const m =
    row.metadata &&
    typeof row.metadata === "object" &&
    !Array.isArray(row.metadata)
      ? (row.metadata as Record<string, unknown>)
      : {};
  return {
    id: row.id,
    action: row.action,
    actorType: row.actorType,
    actorName: row.actorName,
    note: scalar<string>(m.note, "string"),
    choice: scalar<string>(m.choice, "string"),
    applied: scalar<boolean>(m.applied, "boolean"),
    outcome: scalar<string>(m.outcome, "string"),
    createdAt: row.createdAt,
  };
}

/** One case of this community (null case for any other id), its member's history and its audit events. */
export async function loadCaseDetail(
  communityId: string,
  caseId: string,
  canManage: boolean,
): Promise<CaseDetail> {
  const db = getDb();
  const row = await db.moderationCase.findFirst({
    where: { id: caseId, communityId },
    select: caseSelect,
  });
  if (!row) return { canManage, case: null, previous: [], events: [] };
  const [previous, events] = await Promise.all([
    db.moderationCase.findMany({
      where: {
        communityId,
        targetDiscordId: row.targetDiscordId,
        id: { not: row.id },
      },
      select: caseSelect,
      orderBy: NEWEST_FIRST,
      take: PREVIOUS_CASES_LIMIT,
    }),
    db.auditEvent.findMany({
      where: { communityId, entityType: "moderation_case", entityId: row.id },
      select: {
        id: true,
        action: true,
        actorType: true,
        actorName: true,
        metadata: true,
        createdAt: true,
      },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      take: CASE_EVENTS_LIMIT,
    }),
  ]);
  return {
    canManage,
    case: toCase(row),
    previous: previous.map(toCase),
    events: events.map(toEvent),
  };
}
