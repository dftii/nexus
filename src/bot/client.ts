import { Client, GatewayIntentBits, Options } from "discord.js";

/**
 * The bot's Gateway intents. EXACTLY these two, no more:
 * - `Guilds`: guild create/delete (installation tracking) and the guild cache.
 * - `GuildMessages`: message events (metadata only; content is never read).
 *
 * Deliberately NOT requested: MessageContent, GuildMembers, GuildPresences
 * (privileged, and not needed for Phase 3).
 */
export const BOT_INTENTS = [
  GatewayIntentBits.Guilds,
  GatewayIntentBits.GuildMessages,
] as const;

export function createBotClient(): Client {
  return new Client({
    intents: [...BOT_INTENTS],
    // Messages are processed as they arrive and never kept: no message cache.
    makeCache: Options.cacheWithLimits({ MessageManager: 0 }),
    rest: {
      // @discordjs/rest retries timeouts, ECONNRESET and 5xx by default. For a
      // channel.send that can post the same automation message twice (the first
      // request may have been processed), so no retries: an unanswered send is
      // recorded as UNCERTAIN and never resent automatically. The bot makes no
      // other REST calls that would need them.
      retries: 0,
      // Reject instead of sleeping through a 429 on a channel route: a long
      // Retry-After would hold the evaluator pass; the execution is marked
      // RATE_LIMITED (retryable) and tried again on a later pass.
      rejectOnRateLimit: ["/channels/"],
    },
  });
}
