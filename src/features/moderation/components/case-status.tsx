import {
  CheckCircle2,
  CircleHelp,
  Clock,
  RefreshCw,
  XCircle,
  type LucideIcon,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import type { ModerationCaseStatus } from "@/generated/prisma/enums";
import {
  MAX_MODERATION_ATTEMPTS,
  MODERATION_ACTION_LABELS,
  formatDuration,
} from "@/lib/moderation";
import type { CaseView } from "@/server/moderation";

const STATUS: Record<
  ModerationCaseStatus,
  {
    label: string;
    icon: LucideIcon;
    variant: "default" | "secondary" | "destructive" | "outline";
  }
> = {
  PENDING: { label: "Pending", icon: Clock, variant: "secondary" },
  RUNNING: { label: "Applying", icon: RefreshCw, variant: "secondary" },
  SUCCEEDED: { label: "Done", icon: CheckCircle2, variant: "default" },
  FAILED: { label: "Failed", icon: XCircle, variant: "destructive" },
  UNCERTAIN: { label: "Unconfirmed", icon: CircleHelp, variant: "outline" },
};

/** Status chip. The text carries the meaning; colour and icon only help. */
export function CaseStatusBadge({ status }: { status: ModerationCaseStatus }) {
  const { label, icon: Icon, variant } = STATUS[status];
  return (
    <Badge variant={variant}>
      <Icon aria-hidden="true" />
      {label}
    </Badge>
  );
}

/** "Timeout (1 hour)", "Warning", "Timeout removal". */
export function caseTitle(c: Pick<CaseView, "actionType" | "durationSeconds">) {
  const label = MODERATION_ACTION_LABELS[c.actionType];
  return c.durationSeconds
    ? `${label} (${formatDuration(c.durationSeconds)})`
    : label;
}

/** Whether the bot may still touch this case (the pages poll while true). */
export const isInFlight = (c: Pick<CaseView, "status">) =>
  c.status === "PENDING" || c.status === "RUNNING";

/**
 * Safe explanation of a case: text comes from our own tables (the server already
 * mapped the error code), never from stored free text. Null = nothing to say.
 */
export function caseNote(c: CaseView): string | null {
  const parts: string[] = [];
  if (c.status === "PENDING") parts.push("Waiting for the bot to pick it up.");
  if (c.safeError) parts.push(c.safeError);
  if (
    c.status === "FAILED" &&
    c.retryable &&
    c.attempts < MAX_MODERATION_ATTEMPTS
  ) {
    parts.push("The bot will try again.");
  }
  if (c.status === "UNCERTAIN" && c.verifiedAt && !c.resolvedAt) {
    parts.push("The bot checked Discord and could not confirm it.");
  }
  if (c.resolvedAt) {
    parts.push(
      c.status === "SUCCEEDED"
        ? "A moderator confirmed it was applied."
        : "A moderator confirmed it was not applied.",
    );
  }
  return parts.length > 0 ? parts.join(" ") : null;
}

export const memberLabel = (
  c: Pick<CaseView, "targetDiscordId" | "targetUsername">,
) =>
  c.targetUsername
    ? `${c.targetUsername} (${c.targetDiscordId})`
    : c.targetDiscordId;
