import "server-only";

import type { AuditFilters } from "@/lib/audit-params";
import { getActiveCommunity, type UserCommunity } from "@/server/communities";
import { canViewModeration } from "@/server/moderation/access";
import { loadAuditPage, type AuditPage } from "./queries";

export type AuditPageResult =
  | ({ status: "ok"; community: UserCommunity } & AuditPage)
  | { status: "denied"; community: UserCommunity }
  /** The database failed; `community` is known only if it loaded before. */
  | { status: "error"; community: UserCommunity | null };

/**
 * Page loader. The community comes only from `getActiveCommunity`
 * (membership-validated); nothing about it is read from the URL. Null = the
 * user has no community. Never throws.
 */
export async function getAuditPage(
  userId: string,
  filters: AuditFilters,
): Promise<AuditPageResult | null> {
  let community: UserCommunity | null = null;
  try {
    community = await getActiveCommunity(userId);
    if (!community) return null;
    if (!canViewModeration(community.role)) {
      return { status: "denied", community };
    }
    return {
      status: "ok",
      community,
      ...(await loadAuditPage(community.id, filters)),
    };
  } catch {
    // Details (connection strings, SQL) never reach the page.
    return { status: "error", community };
  }
}
