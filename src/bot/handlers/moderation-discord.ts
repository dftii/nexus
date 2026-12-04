import {
  DiscordAPIError,
  HTTPError,
  PermissionFlagsBits,
  RateLimitError,
  type Client,
  type GuildMember,
} from "discord.js";
import type { ModerationErrorCode } from "@/lib/moderation";
import type {
  Failure,
  ModerationDiscord,
  ReadFailure,
} from "../services/moderation-executor";

/**
 * discord.js adapter for the moderation executor. Reads come from the Gateway
 * cache (guild, own member and permissions) plus ONE REST member fetch, which
 * needs no privileged intent. The only write is the member's communication
 * timeout.
 */

/** The error codes Discord answered with, or null when it did not answer. */
function definiteError(
  error: unknown,
): { errorCode: ModerationErrorCode; retryable: boolean } | null {
  if (error instanceof RateLimitError) {
    return { errorCode: "RATE_LIMITED", retryable: true };
  }
  if (error instanceof DiscordAPIError || error instanceof HTTPError) {
    const { status } = error;
    const code = error instanceof DiscordAPIError ? error.code : undefined;
    if (status === 429) return { errorCode: "RATE_LIMITED", retryable: true };
    if (code === 10007 || code === 10013 || status === 404) {
      return { errorCode: "MEMBER_NOT_FOUND", retryable: false };
    }
    if (code === 50013 || code === 50001 || status === 403) {
      return { errorCode: "MISSING_PERMISSIONS", retryable: false };
    }
    if (status >= 400 && status < 500) {
      return { errorCode: "DISCORD_ERROR", retryable: false };
    }
  }
  return null;
}

/**
 * A failed member READ: nothing was written, so even an unknown failure (5xx,
 * network, timeout) is FAILED and retryable.
 *
 *   429 / rate-limit rejection        RATE_LIMITED       retryable
 *   404 or code 10007 / 10013         MEMBER_NOT_FOUND
 *   403, code 50013 or 50001          MISSING_PERMISSIONS
 *   other 4xx                         DISCORD_ERROR
 *   5xx / no response                 GUILD_UNAVAILABLE  retryable
 */
export function classifyReadError(error: unknown): ReadFailure {
  const known = definiteError(error) ?? {
    errorCode: "GUILD_UNAVAILABLE" as const,
    retryable: true,
  };
  return { ok: false, status: "FAILED", ...known };
}

/**
 * A failed WRITE. The question is whether Discord ANSWERED: an answer that is
 * not a 5xx proves nothing changed (FAILED); a 5xx or no answer at all leaves
 * it unknown (UNCERTAIN, UNCONFIRMED), and that is never retried automatically.
 * Same table as above, except 5xx / no response = UNCERTAIN UNCONFIRMED.
 */
export function classifyWriteError(error: unknown): Failure {
  const known = definiteError(error);
  return known
    ? { ok: false, status: "FAILED", ...known }
    : {
        ok: false,
        status: "UNCERTAIN",
        errorCode: "UNCONFIRMED",
        retryable: false,
      };
}

export function createModerationDiscord(client: Client): ModerationDiscord {
  const seat = (guildId: string) => {
    const guild = client.guilds.cache.get(guildId);
    const me = guild?.members.me;
    return guild && guild.available && me ? { guild, me } : null;
  };

  return {
    guild(guildId) {
      const found = seat(guildId);
      return found
        ? {
            botUserId: found.me.id,
            canModerateMembers: found.me.permissions.has(
              PermissionFlagsBits.ModerateMembers,
            ),
          }
        : null;
    },

    async fetchMember(guildId, userId) {
      const found = seat(guildId);
      if (!found) {
        return {
          ok: false,
          status: "FAILED",
          errorCode: "GUILD_UNAVAILABLE",
          retryable: true,
        };
      }
      const { guild, me } = found;
      let member: GuildMember;
      try {
        member = await guild.members.fetch({ user: userId, force: true });
      } catch (error) {
        return classifyReadError(error);
      }
      return {
        ok: true,
        member: {
          username: member.user.username,
          isOwner: member.id === guild.ownerId,
          isAdministrator: member.permissions.has(
            PermissionFlagsBits.Administrator,
          ),
          botOutranks:
            me.roles.highest.comparePositionTo(member.roles.highest) > 0,
          timeoutUntil: member.communicationDisabledUntil,
          async setTimeout(until, reason) {
            try {
              if (until) await member.disableCommunicationUntil(until, reason);
              else await member.timeout(null, reason);
              return { ok: true };
            } catch (error) {
              return classifyWriteError(error);
            }
          },
        },
      };
    },
  };
}
