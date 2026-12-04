import {
  CheckCircle2,
  CircleHelp,
  Clock,
  RefreshCw,
  XCircle,
  type LucideIcon,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import type { AutomationExecutionStatus } from "@/generated/prisma/enums";
import {
  EXECUTION_ERROR_MESSAGES,
  type ExecutionErrorCode,
} from "@/lib/automations";
import type { ExecutionView } from "@/server/automations";

const STATUS: Record<
  AutomationExecutionStatus,
  {
    label: string;
    icon: LucideIcon;
    variant: "default" | "secondary" | "destructive" | "outline";
  }
> = {
  PENDING: { label: "Pending", icon: Clock, variant: "secondary" },
  RUNNING: { label: "Sending", icon: RefreshCw, variant: "secondary" },
  SUCCEEDED: { label: "Sent", icon: CheckCircle2, variant: "default" },
  FAILED: { label: "Failed", icon: XCircle, variant: "destructive" },
  UNCERTAIN: { label: "Unconfirmed", icon: CircleHelp, variant: "outline" },
};

/** Status chip. The text carries the meaning; colour and icon only help. */
export function ExecutionStatusBadge({
  status,
}: {
  status: AutomationExecutionStatus;
}) {
  const { label, icon: Icon, variant } = STATUS[status];
  return (
    <Badge variant={variant}>
      <Icon aria-hidden="true" />
      {label}
    </Badge>
  );
}

/**
 * Safe explanation of an execution: the text comes from our own table by code,
 * never from what is stored (which could carry anything). Null = nothing to say.
 */
export function executionNote(e: ExecutionView): string | null {
  const parts: string[] = [];
  if (e.errorCode) {
    parts.push(
      e.errorCode in EXECUTION_ERROR_MESSAGES
        ? EXECUTION_ERROR_MESSAGES[e.errorCode as ExecutionErrorCode]
        : "The execution did not complete.",
    );
  }
  if (e.resolvedAt) {
    parts.push(
      e.status === "SUCCEEDED"
        ? "An administrator confirmed the message was sent."
        : e.status === "FAILED"
          ? "An administrator allowed a retry."
          : "An administrator reviewed it; it will not be retried.",
    );
  }
  return parts.length > 0 ? parts.join(" ") : null;
}
