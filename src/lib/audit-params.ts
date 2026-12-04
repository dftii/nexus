import { z } from "zod";
import { AUDIT_ACTIONS, type AuditAction } from "./audit";
import { parseUtcDayKey, utcDayKey } from "./utc-day";

/** Rows per audit page. */
export const AUDIT_PAGE_SIZE = 25;
/** Deepest page served (25 per page = 5 000 events); filter by date to go further. */
export const MAX_AUDIT_PAGE = 200;

/** Entity types the trail knows, with their display names. */
export const AUDIT_ENTITY_TYPES = {
  community: "Community",
  automation_rule: "Automation rule",
  automation_execution: "Automation execution",
  moderation_case: "Moderation case",
} as const;

export const AUDIT_ACTOR_TYPES = {
  USER: "A person",
  BOT: "NEXUS bot",
} as const;

export type AuditActorFilter = keyof typeof AUDIT_ACTOR_TYPES;

export interface AuditFilters {
  action: AuditAction | null;
  actor: AuditActorFilter | null;
  entityType: keyof typeof AUDIT_ENTITY_TYPES | null;
  /** First UTC day (inclusive), `YYYY-MM-DD`. */
  from: string | null;
  /** Last UTC day (inclusive), `YYYY-MM-DD`. */
  to: string | null;
  page: number;
}

const ACTIONS = Object.keys(AUDIT_ACTIONS) as [AuditAction, ...AuditAction[]];
const ENTITIES = Object.keys(AUDIT_ENTITY_TYPES) as [
  keyof typeof AUDIT_ENTITY_TYPES,
  ...(keyof typeof AUDIT_ENTITY_TYPES)[],
];

// Every field falls back to "no filter" on anything invalid (arrays, "", junk).
const day = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine((v) => {
    const at = parseUtcDayKey(v);
    // Rejects 2026-13-01 (invalid) and 2026-02-31 (rolls over to March).
    return !Number.isNaN(at.getTime()) && utcDayKey(at) === v;
  })
  .nullable()
  .catch(null);
const schema = z.object({
  action: z.enum(ACTIONS).nullable().catch(null),
  actor: z.enum(["USER", "BOT"]).nullable().catch(null),
  entityType: z.enum(ENTITIES).nullable().catch(null),
  from: day,
  to: day,
  page: z
    .string()
    .regex(/^[1-9]\d{0,2}$/)
    .transform(Number)
    .pipe(z.number().max(MAX_AUDIT_PAGE))
    .catch(1),
});

/** Raw `?action=&actor=&entity=&from=&to=&page=` -> safe filters. */
export function parseAuditParams(raw: Record<string, unknown>): AuditFilters {
  const parsed = schema.parse({
    action: raw.action ?? null,
    actor: raw.actor ?? null,
    entityType: raw.entity ?? null,
    from: raw.from ?? null,
    to: raw.to ?? null,
    page: raw.page,
  });
  // A reversed range means the same days the other way round.
  return parsed.from && parsed.to && parsed.from > parsed.to
    ? { ...parsed, from: parsed.to, to: parsed.from }
    : parsed;
}

/** `/moderation/audit?...` for `filters` (only the ones that are set). */
export function auditHref(filters: AuditFilters, page = filters.page): string {
  const query = new URLSearchParams();
  if (filters.action) query.set("action", filters.action);
  if (filters.actor) query.set("actor", filters.actor);
  if (filters.entityType) query.set("entity", filters.entityType);
  if (filters.from) query.set("from", filters.from);
  if (filters.to) query.set("to", filters.to);
  if (page > 1) query.set("page", String(page));
  const text = query.toString();
  return text ? `/moderation/audit?${text}` : "/moderation/audit";
}
