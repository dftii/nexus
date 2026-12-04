import { z } from "zod";
import {
  MODERATION_ACTIONS,
  MODERATION_STATUSES,
  sanitizeReason,
  type ModerationAction,
  type ModerationStatus,
} from "./moderation";
import { parseUtcDayKey } from "./utc-day";

/** Rows per page of the case list. */
export const MODERATION_PAGE_SIZE = 25;
/** Deepest page served (25 per page = 2 500 cases); deeper links fall back to 1. */
export const MAX_MODERATION_PAGE = 100;
export const MAX_SEARCH_LENGTH = 100;

export interface CaseFilters {
  /** Discord user id or part of a recorded username. */
  q: string | null;
  action: ModerationAction | null;
  status: ModerationStatus | null;
  /** UTC day keys (`YYYY-MM-DD`), both inclusive. */
  from: string | null;
  to: string | null;
  page: number;
}

export const DEFAULT_CASE_FILTERS: CaseFilters = {
  q: null,
  action: null,
  status: null,
  from: null,
  to: null,
  page: 1,
};

const queryText = z
  .string()
  .transform(sanitizeReason)
  .pipe(z.string().min(1).max(MAX_SEARCH_LENGTH))
  .nullable()
  .catch(null);

const dayKey = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine((v) => {
    const d = parseUtcDayKey(v);
    return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
  })
  .nullable()
  .catch(null);

const page = z
  .string()
  .regex(/^[1-9]\d{0,2}$/)
  .transform(Number)
  .pipe(z.number().max(MAX_MODERATION_PAGE))
  .catch(1);

/** `?q=&action=&status=&from=&to=&page=` -> safe values; anything invalid is the default. */
export function parseCaseFilters(raw: Record<string, unknown>): CaseFilters {
  return {
    q: queryText.parse(raw.q ?? null),
    action: z
      .enum(MODERATION_ACTIONS)
      .nullable()
      .catch(null)
      .parse(raw.action ?? null),
    status: z
      .enum(MODERATION_STATUSES)
      .nullable()
      .catch(null)
      .parse(raw.status ?? null),
    from: dayKey.parse(raw.from ?? null),
    to: dayKey.parse(raw.to ?? null),
    page: page.parse(raw.page),
  };
}

/** Shareable URL of the cases page: defaults are left out. */
export function moderationHref(
  filters: CaseFilters,
  override: Partial<CaseFilters> = {},
): string {
  const f = { ...filters, ...override };
  const params = new URLSearchParams();
  for (const key of ["q", "action", "status", "from", "to"] as const) {
    if (f[key]) params.set(key, f[key]);
  }
  if (f.page > 1) params.set("page", String(f.page));
  const qs = params.toString();
  return qs ? `/moderation?${qs}` : "/moderation";
}

/** True when any filter (not the page) is set. */
export function hasCaseFilters(f: CaseFilters): boolean {
  return Boolean(f.q || f.action || f.status || f.from || f.to);
}
