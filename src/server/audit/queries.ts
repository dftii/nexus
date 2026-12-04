import "server-only";

import { AUDIT_PAGE_SIZE, type AuditFilters } from "@/lib/audit-params";
import { addUtcDays, parseUtcDayKey } from "@/lib/utc-day";
import { getDb } from "@/server/db";

export interface AuditRow {
  id: string;
  createdAt: Date;
  actorType: "USER" | "BOT";
  actorName: string | null;
  actorDiscordId: string | null;
  action: string;
  entityType: string;
  entityId: string;
  metadata: { key: string; value: string }[];
}

export interface AuditPage {
  rows: AuditRow[];
  hasNextPage: boolean;
}

/** Scalars only, as text; anything else in the JSON is dropped. */
function metadataEntries(json: unknown): AuditRow["metadata"] {
  if (typeof json !== "object" || json === null || Array.isArray(json)) {
    return [];
  }
  const out: AuditRow["metadata"] = [];
  // Sorted: jsonb does not keep the insertion order.
  for (const [key, value] of Object.entries(json)
    .sort(([a], [b]) => a.localeCompare(b))
    .slice(0, 20)) {
    if (value === null) out.push({ key, value: "none" });
    else if (["string", "number", "boolean"].includes(typeof value)) {
      out.push({ key, value: String(value).slice(0, 512) });
    }
  }
  return out;
}

/**
 * One page of ONE community's audit events, newest first (id breaks ties so
 * pages never overlap). The extra row only tells whether a next page exists.
 */
export async function loadAuditPage(
  communityId: string,
  filters: AuditFilters,
): Promise<AuditPage> {
  const { action, actor, entityType, from, to, page } = filters;
  const found = await getDb().auditEvent.findMany({
    where: {
      communityId,
      ...(action ? { action } : {}),
      ...(actor ? { actorType: actor } : {}),
      ...(entityType ? { entityType } : {}),
      ...(from || to
        ? {
            createdAt: {
              ...(from ? { gte: parseUtcDayKey(from) } : {}),
              ...(to ? { lt: addUtcDays(parseUtcDayKey(to), 1) } : {}),
            },
          }
        : {}),
    },
    select: {
      id: true,
      createdAt: true,
      actorType: true,
      actorName: true,
      actorDiscordId: true,
      action: true,
      entityType: true,
      entityId: true,
      metadata: true,
    },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    skip: (page - 1) * AUDIT_PAGE_SIZE,
    take: AUDIT_PAGE_SIZE + 1,
  });
  return {
    hasNextPage: found.length > AUDIT_PAGE_SIZE,
    rows: found.slice(0, AUDIT_PAGE_SIZE).map(({ metadata, ...row }) => ({
      ...row,
      metadata: metadataEntries(metadata),
    })),
  };
}
