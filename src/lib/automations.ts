import { z } from "zod";
import { utcDayKey } from "./utc-day";

/**
 * Automation rules (Phase 5), shared by the web app (validates on write) and
 * the bot (re-validates on read: a row is never trusted just because it is in
 * the database). Pure: no I/O, safe in client components.
 *
 * Supported: trigger MESSAGE_THRESHOLD (recorded messages in one UTC calendar
 * day reach a threshold, optionally in one channel) and action
 * SEND_CHANNEL_MESSAGE (a fixed text, no templates, no mentions).
 */

/** Discord ids are snowflakes: 17 to 20 decimal digits. */
const snowflake = z.string().regex(/^\d{17,20}$/, { error: "Pick a channel" });

export const RULE_NAME_MAX = 80;
export const THRESHOLD_MAX = 100_000;
/** Discord's limit for a message's text. */
export const MESSAGE_CONTENT_MAX = 2000;
/** Rules per community; a guard against runaway creation, not a product tier. */
export const MAX_RULES_PER_COMMUNITY = 25;

/**
 * Channel types the action may post to: text and announcement channels.
 * Trigger filters accept any message-bearing channel the bot has seen.
 */
export const SENDABLE_CHANNEL_TYPES: ReadonlySet<number> = new Set([0, 5]);

export const messageThresholdTriggerSchema = z.object({
  threshold: z.coerce
    .number({ error: "Enter a number" })
    .int({ error: "Use a whole number" })
    .min(1, { error: "The threshold must be at least 1" })
    .max(THRESHOLD_MAX, { error: `At most ${THRESHOLD_MAX}` }),
  /** The only window in this phase: one UTC calendar day. */
  window: z.literal("UTC_DAY"),
  /** Count only this channel; null = every channel of the community. */
  channelId: snowflake.nullable(),
});

export const sendChannelMessageActionSchema = z.object({
  channelId: snowflake,
  content: z
    .string()
    .trim()
    .min(1, { error: "Write the message to send" })
    .max(MESSAGE_CONTENT_MAX, {
      error: `At most ${MESSAGE_CONTENT_MAX} characters`,
    }),
});

export const ruleInputSchema = z.object({
  name: z
    .string()
    .trim()
    .min(1, { error: "Give the rule a name" })
    .max(RULE_NAME_MAX, { error: `At most ${RULE_NAME_MAX} characters` }),
  enabled: z.boolean(),
  trigger: messageThresholdTriggerSchema,
  action: sendChannelMessageActionSchema,
});

export type MessageThresholdTrigger = z.infer<
  typeof messageThresholdTriggerSchema
>;
export type SendChannelMessageAction = z.infer<
  typeof sendChannelMessageActionSchema
>;
export type RuleInput = z.infer<typeof ruleInputSchema>;

/**
 * Deterministic execution key: one rule fires at most once per UTC day. The
 * database enforces it with a unique index, so concurrent evaluations of the
 * same rule and window can never both claim it.
 */
export function executionKey(ruleId: string, windowStart: Date): string {
  return `${ruleId}:${utcDayKey(windowStart)}`;
}

/** Bounded retries for FAILED executions marked retryable (same window only). */
export const MAX_SEND_ATTEMPTS = 3;

/**
 * Stable error codes stored on executions. Safe to show: no ids of other
 * communities, no tokens, no message content.
 */
export const EXECUTION_ERROR_MESSAGES = {
  CHANNEL_NOT_FOUND:
    "The target channel no longer exists or the bot cannot see it.",
  CHANNEL_NOT_IN_COMMUNITY:
    "The target channel does not belong to this server. Edit the rule.",
  CHANNEL_NOT_SENDABLE: "The target channel does not accept text messages.",
  MISSING_PERMISSIONS:
    "The bot lacks View Channel or Send Messages in the target channel (server role or channel overrides).",
  GUILD_UNAVAILABLE: "Discord reported the server as unavailable.",
  RULE_DISABLED: "The rule was paused before the message was sent.",
  INVALID_CONFIG: "The rule's saved configuration is invalid. Edit the rule.",
  RATE_LIMITED: "Discord asked the bot to slow down; it will retry.",
  DISCORD_ERROR: "Discord rejected the message.",
  SEND_UNCONFIRMED:
    "Discord did not confirm the message (timeout or network error). It may or may not have been posted.",
  INTERRUPTED:
    "The bot stopped while sending. The message may or may not have been posted.",
} as const;

export type ExecutionErrorCode = keyof typeof EXECUTION_ERROR_MESSAGES;
