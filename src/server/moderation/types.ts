import type {
  ModerationActionType,
  ModerationCaseStatus,
} from "@/generated/prisma/enums";
import type { CaseFilters } from "@/lib/moderation-params";

/** A case as the UI sees it: the stored error text is replaced by a safe message. */
export interface CaseView {
  id: string;
  actionType: ModerationActionType;
  status: ModerationCaseStatus;
  targetDiscordId: string;
  targetUsername: string | null;
  reason: string;
  durationSeconds: number | null;
  moderatorName: string;
  moderatorDiscordId: string;
  attempts: number;
  retryable: boolean;
  errorCode: string | null;
  /** From MODERATION_ERROR_MESSAGES by code; never the stored text. */
  safeError: string | null;
  timeoutUntil: Date | null;
  verifiedAt: Date | null;
  resolvedAt: Date | null;
  createdAt: Date;
  completedAt: Date | null;
}

export interface ActiveTimeout {
  caseId: string;
  targetDiscordId: string;
  targetUsername: string | null;
  until: Date;
}

export interface ModerationStats {
  totalCases: number;
  warningsLast7Days: number;
  /** Members with a confirmed timeout that has not ended or been removed. */
  activeTimeouts: ActiveTimeout[];
  /** PENDING or RUNNING. */
  inProgress: number;
  /** UNCERTAIN not yet resolved, plus FAILED in the last 7 days. */
  needsAttention: number;
}

export interface ModerationOverview {
  canManage: boolean;
  stats: ModerationStats;
  filters: CaseFilters;
  /** Cases matching the filters. */
  total: number;
  cases: CaseView[];
  hasNextPage: boolean;
}

export interface AuditEventView {
  id: string;
  action: string;
  actorType: "USER" | "BOT";
  actorName: string | null;
  /** Only the few scalar fields the case page shows. */
  note: string | null;
  choice: string | null;
  applied: boolean | null;
  outcome: string | null;
  createdAt: Date;
}

export interface CaseDetail {
  canManage: boolean;
  /** Null: no such case in this community. */
  case: CaseView | null;
  /** Other cases of the same member, newest first. */
  previous: CaseView[];
  events: AuditEventView[];
}

export type ModerationErrorKind =
  | "no_community"
  | "forbidden"
  | "not_found"
  | "invalid"
  | "in_progress"
  | "already_resolved"
  | "db_error";

export type ModerationFailure = {
  status: "error";
  code: ModerationErrorKind;
  /** Field name to a short message. */
  fieldErrors?: Record<string, string>;
};

export type ModerationResult = { status: "ok" } | ModerationFailure;
export type CreateCaseResult =
  { status: "ok"; caseId: string } | ModerationFailure;

export type ResolveChoice = "applied" | "not_applied";
