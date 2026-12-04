/**
 * Bot invitation link. Pure: no I/O, no secrets. The client id is the public
 * OAuth application id (`AUTH_DISCORD_ID`), the same value that appears in the
 * sign-in URL; the client secret and the bot token never reach this module.
 */

import { PermissionFlagsBits } from "discord-api-types/v10";

/**
 * Permission bits requested for the bot: View Channels (so the Gateway
 * delivers message events for the channels it can see), Send Messages (Phase 5
 * automations post their fixed message) and Moderate Members (Phase 7
 * timeouts). Nothing else: no Manage *, no Administrator, no Kick/Ban, no View
 * Audit Log, and the invite does not ask for the `applications.commands`
 * scope. Moderate Members is bit 40, beyond 32-bit integers, hence a bigint
 * (sent as a decimal string). Changing this URL does not change servers the
 * bot is already in: those must re-authorize, or an admin gives the bot's role
 * the permission.
 */
export const BOT_INVITE_PERMISSIONS =
  PermissionFlagsBits.ViewChannel |
  PermissionFlagsBits.SendMessages |
  PermissionFlagsBits.ModerateMembers;

const AUTHORIZE_URL = "https://discord.com/oauth2/authorize";

/** Discord ids are snowflakes: 17 to 20 decimal digits. */
const SNOWFLAKE = /^\d{17,20}$/;

export function isSnowflake(value: string | null | undefined): value is string {
  return typeof value === "string" && SNOWFLAKE.test(value);
}

/**
 * Invite URL that pre-selects `guildId` (and locks the server picker) for the
 * application `clientId`. Returns null when either id is missing or not a
 * snowflake, e.g. when auth is not configured.
 */
export function buildBotInviteUrl({
  clientId,
  guildId,
}: {
  clientId: string | null | undefined;
  guildId: string | null | undefined;
}): string | null {
  if (!isSnowflake(clientId) || !isSnowflake(guildId)) return null;
  const params = new URLSearchParams({
    client_id: clientId,
    scope: "bot",
    permissions: BOT_INVITE_PERMISSIONS.toString(),
    guild_id: guildId,
    disable_guild_select: "true",
  });
  return `${AUTHORIZE_URL}?${params.toString()}`;
}
