import {
  ChannelType,
  DiscordAPIError,
  HTTPError,
  PermissionFlagsBits,
  RateLimitError,
  type Client,
  type GuildMember,
} from "discord.js";
import { SENDABLE_CHANNEL_TYPES } from "@/lib/automations";
import type {
  AutomationSender,
  ChannelAccess,
  SendResult,
} from "../services/automation-evaluator";

/** discord.js adapters for the automation evaluator (Gateway cache + one send). */

const BOT_POST_PERMISSIONS = [
  PermissionFlagsBits.ViewChannel,
  PermissionFlagsBits.SendMessages,
];

const THREAD_TYPES: ReadonlySet<number> = new Set([
  ChannelType.PublicThread,
  ChannelType.PrivateThread,
  ChannelType.AnnouncementThread,
]);

/** The only channel fields read; a discord.js channel satisfies it structurally. */
export interface PermissionSource {
  readonly type: number;
  readonly guild?: { readonly members: { readonly me: GuildMember | null } };
  permissionsFor?(member: GuildMember): { has(bits: bigint[]): boolean } | null;
}

/**
 * Can the bot itself post here (View Channel + Send Messages after overrides)?
 * Null = unknown (own member not cached yet) or not applicable (threads use
 * Send Messages in Threads, and are never an automation target).
 */
export function botCanSend(channel: PermissionSource): boolean | null {
  if (THREAD_TYPES.has(channel.type)) return null;
  const me = channel.guild?.members.me;
  if (!me || !channel.permissionsFor) return null;
  const permissions = channel.permissionsFor(me);
  return permissions ? permissions.has(BOT_POST_PERMISSIONS) : null;
}

type SendFailure = Extract<SendResult, { ok: false }>;

const failed = (
  errorCode: SendFailure["errorCode"],
  retryable = false,
): SendFailure => ({ ok: false, status: "FAILED", errorCode, retryable });

/**
 * Map a thrown send error to an outcome. The question is whether Discord
 * ANSWERED: an answer that is not a 5xx proves the message was not posted
 * (FAILED); a 5xx or no answer at all (timeout, network) leaves it unknown
 * (UNCERTAIN), and an UNCERTAIN execution is never resent automatically.
 *
 *   429 / rate-limit rejection        FAILED     RATE_LIMITED       retryable
 *   403, code 50013 or 50001          FAILED     MISSING_PERMISSIONS
 *   404 or code 10003                 FAILED     CHANNEL_NOT_FOUND
 *   other 4xx                         FAILED     DISCORD_ERROR
 *   5xx                               UNCERTAIN  SEND_UNCONFIRMED
 *   no response (abort, network, ...) UNCERTAIN  SEND_UNCONFIRMED
 */
export function classifySendError(error: unknown): SendFailure {
  if (error instanceof RateLimitError) return failed("RATE_LIMITED", true);
  if (error instanceof DiscordAPIError || error instanceof HTTPError) {
    const { status } = error;
    const code = error instanceof DiscordAPIError ? error.code : undefined;
    if (status === 429) return failed("RATE_LIMITED", true);
    if (code === 50013 || code === 50001 || status === 403) {
      return failed("MISSING_PERMISSIONS");
    }
    if (code === 10003 || status === 404) return failed("CHANNEL_NOT_FOUND");
    if (status >= 400 && status < 500) return failed("DISCORD_ERROR");
  }
  return {
    ok: false,
    status: "UNCERTAIN",
    errorCode: "SEND_UNCONFIRMED",
    retryable: false,
  };
}

export function createDiscordSender(client: Client): AutomationSender {
  return {
    async send(channelId, content) {
      const channel = client.channels.cache.get(channelId);
      if (!channel?.isSendable()) return failed("CHANNEL_NOT_FOUND");
      try {
        const message = await channel.send({
          content,
          // The text is fixed by the admin, but pings are never wanted.
          allowedMentions: { parse: [] },
        });
        return { ok: true, messageId: message.id };
      } catch (error) {
        return classifySendError(error);
      }
    },
  };
}

/** Gateway cache only (no REST): guild, channel, type and the bot's own permissions. */
export function createChannelAccess(client: Client): ChannelAccess {
  return {
    check(guildId, channelId) {
      const unavailable = {
        ok: false,
        errorCode: "GUILD_UNAVAILABLE",
        retryable: true,
      } as const;
      const guild = client.guilds.cache.get(guildId);
      const me = guild?.members.me;
      if (!guild || !guild.available || !me) return unavailable;

      const channel = client.channels.cache.get(channelId);
      if (!channel) {
        return { ok: false, errorCode: "CHANNEL_NOT_FOUND", retryable: false };
      }
      if (channel.isDMBased() || channel.guildId !== guildId) {
        return {
          ok: false,
          errorCode: "CHANNEL_NOT_IN_COMMUNITY",
          retryable: false,
        };
      }
      if (!SENDABLE_CHANNEL_TYPES.has(channel.type) || !channel.isTextBased()) {
        return {
          ok: false,
          errorCode: "CHANNEL_NOT_SENDABLE",
          retryable: false,
        };
      }
      const permissions = channel.permissionsFor(me);
      if (!permissions?.has(BOT_POST_PERMISSIONS)) {
        return {
          ok: false,
          errorCode: "MISSING_PERMISSIONS",
          retryable: false,
        };
      }
      return { ok: true };
    },
  };
}
