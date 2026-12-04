/**
 * NEXUS's own audit trail (Phase 7): the action names both processes write and
 * their display labels. This is not Discord's server Audit Log. Pure: safe in
 * client components.
 */
export const AUDIT_ACTIONS = {
  "moderation.warn.requested": "Warning requested",
  "moderation.timeout.requested": "Timeout requested",
  "moderation.timeout_remove.requested": "Timeout removal requested",
  "moderation.case.succeeded": "Moderation action succeeded",
  "moderation.case.failed": "Moderation action failed",
  "moderation.case.uncertain": "Moderation action unconfirmed",
  "moderation.case.verified": "Unconfirmed action checked in Discord",
  "moderation.case.resolved": "Unconfirmed action resolved",
  "moderation.case.corrected": "Case correction added",
  "xp.settings.updated": "XP settings changed",
  "automation.rule.created": "Automation rule created",
  "automation.rule.updated": "Automation rule edited",
  "automation.rule.enabled": "Automation rule enabled",
  "automation.rule.disabled": "Automation rule paused",
  "automation.rule.deleted": "Automation rule deleted",
  "automation.execution.resolved": "Automation execution resolved",
  "community.connected": "Community connected",
} as const;

export type AuditAction = keyof typeof AUDIT_ACTIONS;

/** Metadata values are small scalars only (no nested objects, no bodies). */
export type AuditMetadata = Record<string, string | number | boolean | null>;

export function auditActionLabel(action: string): string {
  return (AUDIT_ACTIONS as Record<string, string>)[action] ?? action;
}

const MAX_METADATA_KEYS = 20;
const MAX_METADATA_STRING = 512;

export interface AuditInput {
  communityId: string;
  /** A NEXUS user (snapshot of their Discord identity) or the bot process. */
  actor:
    | { type: "USER"; userId: string; discordId: string; name: string }
    | { type: "BOT" };
  action: AuditAction;
  entityType: string;
  entityId: string;
  correlationId?: string | null;
  metadata?: AuditMetadata;
}

/**
 * The row to insert into `audit_events` (both processes use it, so the
 * metadata rules live in one place): scalars only, at most 20 keys, strings
 * capped at 512 characters.
 */
export function auditEventData(input: AuditInput) {
  const metadata: AuditMetadata = {};
  for (const [key, value] of Object.entries(input.metadata ?? {}).slice(
    0,
    MAX_METADATA_KEYS,
  )) {
    if (value === null || typeof value === "boolean") metadata[key] = value;
    else if (typeof value === "number" && Number.isFinite(value))
      metadata[key] = value;
    else if (typeof value === "string")
      metadata[key] = value.slice(0, MAX_METADATA_STRING);
  }
  const user = input.actor.type === "USER" ? input.actor : null;
  return {
    communityId: input.communityId,
    actorType: input.actor.type,
    actorUserId: user?.userId ?? null,
    actorDiscordId: user?.discordId ?? null,
    actorName: user?.name ?? null,
    action: input.action,
    entityType: input.entityType,
    entityId: input.entityId,
    correlationId: input.correlationId ?? null,
    metadata,
  };
}
