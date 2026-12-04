import "server-only";

import type { CommunityRole } from "@/generated/prisma/enums";

/** Who may open /moderation and the audit trail (read-only for MODERATOR). */
export function canViewModeration(role: CommunityRole): boolean {
  return role === "OWNER" || role === "ADMIN" || role === "MODERATOR";
}

/** Who may request moderation actions, resolve them and add corrections. */
export function canManageModeration(role: CommunityRole): boolean {
  return role === "OWNER" || role === "ADMIN";
}
