import "server-only";

import type { CommunityRole } from "@/generated/prisma/enums";

/** Only these roles may view or manage automations. */
export function canManageAutomations(role: CommunityRole): boolean {
  return role === "OWNER" || role === "ADMIN";
}
