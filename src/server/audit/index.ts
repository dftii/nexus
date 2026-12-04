import "server-only";

import { auditEventData, type AuditInput } from "@/lib/audit";
import type { Prisma } from "@/generated/prisma/client";
import { getDb } from "@/server/db";

type AuditWriter = Pick<Prisma.TransactionClient, "auditEvent">;

/**
 * Append one event to the NEXUS audit trail. Pass the transaction client when
 * the audited change is written in a transaction, so both commit together.
 */
export async function recordAudit(
  input: AuditInput,
  db: AuditWriter = getDb(),
): Promise<void> {
  await db.auditEvent.create({ data: auditEventData(input) });
}

/** Actor snapshot for a NEXUS user: Discord id and display name at this moment. */
export async function userActor(
  userId: string,
  db: Pick<Prisma.TransactionClient, "user"> = getDb(),
): Promise<Extract<AuditInput["actor"], { type: "USER" }>> {
  const user = await db.user.findUniqueOrThrow({
    where: { id: userId },
    select: { discordId: true, username: true, displayName: true },
  });
  return {
    type: "USER",
    userId,
    discordId: user.discordId,
    name: user.displayName ?? user.username,
  };
}
