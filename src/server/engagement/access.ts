import "server-only";

import type { CommunityRole } from "@/generated/prisma/enums";

/** Everyone in the community sees the leaderboard; only these roles change XP settings. */
export function canManageEngagement(role: CommunityRole): boolean {
  return role === "OWNER" || role === "ADMIN";
}
