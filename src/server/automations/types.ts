import type { AutomationExecutionStatus } from "@/generated/prisma/enums";
import type {
  MessageThresholdTrigger,
  SendChannelMessageAction,
} from "@/lib/automations";

/** A channel the bot has seen in the community (never typed in by the user). */
export interface ChannelOption {
  id: string;
  name: string;
  /** discord.js `ChannelType` value. */
  type: number;
  /** Null = the bot has not computed it yet. */
  botCanSend: boolean | null;
  deleted: boolean;
}

export interface ExecutionView {
  id: string;
  ruleId: string;
  ruleName: string;
  status: AutomationExecutionStatus;
  /** 00:00Z of the UTC day the rule fired for. */
  windowStart: Date;
  triggerCount: number;
  attempts: number;
  retryable: boolean;
  channelId: string;
  messageId: string | null;
  /** The UI looks it up in EXECUTION_ERROR_MESSAGES; the stored text is never shown. */
  errorCode: string | null;
  resolvedAt: Date | null;
  createdAt: Date;
}

export interface RuleView {
  id: string;
  name: string;
  enabled: boolean;
  /** Null when the stored JSON no longer passes validation. */
  config: {
    trigger: MessageThresholdTrigger;
    action: SendChannelMessageAction;
  } | null;
  lastExecution: ExecutionView | null;
}

export interface AutomationsOverview {
  rules: RuleView[];
  /** Latest executions of the whole community, newest first. */
  executions: ExecutionView[];
  /** Every channel, deleted ones included, to label old rows. */
  channels: ChannelOption[];
}

export interface RuleFormData {
  /** Null on `/automations/new`, and when the id is not one of this community's. */
  rule: RuleView | null;
  /** Live channels only: what the selects offer. */
  channels: ChannelOption[];
}

export type AutomationErrorCode =
  | "no_community"
  | "forbidden"
  | "not_found"
  | "invalid"
  | "duplicate_name"
  | "limit_reached"
  | "channel_unknown"
  | "channel_not_sendable"
  | "already_resolved"
  | "cannot_retry"
  | "db_error";

export type AutomationResult =
  | { status: "ok" }
  | {
      status: "error";
      code: AutomationErrorCode;
      /** Dotted paths ("trigger.threshold") to a short message. */
      fieldErrors?: Record<string, string>;
    };

export type ResolveChoice = "sent" | "retry";
