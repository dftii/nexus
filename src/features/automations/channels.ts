import type { ChannelOption } from "@/server/automations";

/** `#name`, marking channels Discord no longer has; ids are never shown alone. */
export function channelLabel(
  channels: readonly ChannelOption[],
  id: string,
): string {
  const channel = channels.find((c) => c.id === id);
  if (!channel) return "an unknown channel";
  return channel.deleted ? `#${channel.name} (deleted)` : `#${channel.name}`;
}

/** What the bot-permission hint of a channel says (null = nothing to warn). */
export function botSendHint(channel: ChannelOption | undefined): string | null {
  if (!channel) return null;
  if (channel.botCanSend === false) {
    return "The bot can't post in this channel (check its permissions).";
  }
  if (channel.botCanSend === null) {
    return "NEXUS hasn't checked yet whether the bot can post here.";
  }
  return null;
}
