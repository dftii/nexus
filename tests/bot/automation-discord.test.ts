import {
  ChannelType,
  DiscordAPIError,
  GatewayIntentBits,
  HTTPError,
  PermissionFlagsBits,
  RateLimitError,
  type Client,
} from "discord.js";
import { EventEmitter } from "node:events";
import { describe, expect, it, vi } from "vitest";
import { BOT_INTENTS, createBotClient } from "@/bot/client";
import {
  botCanSend,
  classifySendError,
  createChannelAccess,
  createDiscordSender,
} from "@/bot/handlers/automation-discord";
import {
  createChannelDirectory,
  registerChannelHandlers,
} from "@/bot/handlers/channels";
import type { ChannelSync } from "@/bot/services/channel-sync";

const GUILD = "123456789012345678";
const OTHER_GUILD = "923456789012345678";
const CHANNEL = "223456789012345678";

const apiError = (status: number, code = 0) =>
  new DiscordAPIError({ message: "x", code }, code, status, "post", "/x", {});
const rateLimit = () =>
  new RateLimitError({
    timeToReset: 1000,
    retryAfter: 1000,
    sublimitTimeout: 0,
    limit: 5,
    method: "post",
    hash: "h",
    url: "u",
    route: "/channels/:id/messages",
    majorParameter: "m",
    global: false,
    scope: "user",
  });

describe("classifySendError", () => {
  it.each([
    ["429 answer", apiError(429), "FAILED", "RATE_LIMITED", true],
    ["rate-limit rejection", rateLimit(), "FAILED", "RATE_LIMITED", true],
    ["403", apiError(403), "FAILED", "MISSING_PERMISSIONS", false],
    ["50013", apiError(403, 50013), "FAILED", "MISSING_PERMISSIONS", false],
    ["50001", apiError(403, 50001), "FAILED", "MISSING_PERMISSIONS", false],
    ["404", apiError(404), "FAILED", "CHANNEL_NOT_FOUND", false],
    ["10003", apiError(404, 10003), "FAILED", "CHANNEL_NOT_FOUND", false],
    ["other 4xx", apiError(400, 50035), "FAILED", "DISCORD_ERROR", false],
    [
      "5xx",
      new HTTPError(502, "Bad Gateway", "post", "/x", {}),
      "UNCERTAIN",
      "SEND_UNCONFIRMED",
      false,
    ],
    [
      "5xx DiscordAPIError",
      apiError(500),
      "UNCERTAIN",
      "SEND_UNCONFIRMED",
      false,
    ],
    [
      "timeout",
      Object.assign(new Error("aborted"), { name: "AbortError" }),
      "UNCERTAIN",
      "SEND_UNCONFIRMED",
      false,
    ],
    [
      "network",
      new TypeError("fetch failed"),
      "UNCERTAIN",
      "SEND_UNCONFIRMED",
      false,
    ],
    ["non-error", "boom", "UNCERTAIN", "SEND_UNCONFIRMED", false],
  ])("%s", (_name, error, status, errorCode, retryable) => {
    expect(classifySendError(error)).toEqual({
      ok: false,
      status,
      errorCode,
      retryable,
    });
  });
});

describe("createDiscordSender", () => {
  const clientWith = (channel: unknown) =>
    ({
      channels: { cache: new Map(channel ? [[CHANNEL, channel]] : []) },
    }) as unknown as Client;

  it("suppresses every mention and returns the message id", async () => {
    const send = vi.fn(async () => ({ id: "m1" }));
    const sender = createDiscordSender(
      clientWith({ isSendable: () => true, send }),
    );
    const content = "@everyone <@123456789012345678> @here";
    expect(await sender.send(CHANNEL, content)).toEqual({
      ok: true,
      messageId: "m1",
    });
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith({
      content,
      allowedMentions: { parse: [] },
    });
  });

  it("classifies a thrown error and never throws", async () => {
    const send = vi.fn(async () => {
      throw apiError(403, 50013);
    });
    const sender = createDiscordSender(
      clientWith({ isSendable: () => true, send }),
    );
    expect(await sender.send(CHANNEL, "hi")).toMatchObject({
      ok: false,
      errorCode: "MISSING_PERMISSIONS",
    });
  });

  it("does not call send for a channel missing from the cache or not sendable", async () => {
    const send = vi.fn();
    for (const channel of [undefined, { isSendable: () => false, send }]) {
      expect(
        await createDiscordSender(clientWith(channel)).send(CHANNEL, "x"),
      ).toEqual({
        ok: false,
        status: "FAILED",
        errorCode: "CHANNEL_NOT_FOUND",
        retryable: false,
      });
    }
    expect(send).not.toHaveBeenCalled();
  });
});

describe("createChannelAccess", () => {
  const perms = (allowed: boolean) => ({ has: () => allowed });
  function setup({
    guild = {} as Record<string, unknown>,
    channel = {} as Record<string, unknown> | null,
    allowed = true,
  } = {}) {
    const me = { id: "bot" };
    const channelObj = channel && {
      guildId: GUILD,
      type: ChannelType.GuildText,
      isDMBased: () => false,
      isTextBased: () => true,
      permissionsFor: vi.fn(() => perms(allowed)),
      ...channel,
    };
    const client = {
      guilds: {
        cache: new Map([
          [GUILD, { available: true, members: { me }, ...guild }],
        ]),
      },
      channels: { cache: new Map(channelObj ? [[CHANNEL, channelObj]] : []) },
    } as unknown as Client;
    return { check: createChannelAccess(client).check, channelObj, me };
  }

  it("accepts a sendable channel of the guild where the bot has both permissions", () => {
    const { check, channelObj, me } = setup();
    expect(check(GUILD, CHANNEL)).toEqual({ ok: true });
    expect(channelObj!.permissionsFor).toHaveBeenCalledWith(me);
  });

  it("rejects an unknown or unavailable guild (retryable)", () => {
    expect(setup().check(OTHER_GUILD, CHANNEL)).toEqual({
      ok: false,
      errorCode: "GUILD_UNAVAILABLE",
      retryable: true,
    });
    expect(
      setup({ guild: { available: false } }).check(GUILD, CHANNEL),
    ).toMatchObject({ errorCode: "GUILD_UNAVAILABLE", retryable: true });
    expect(
      setup({ guild: { members: { me: null } } }).check(GUILD, CHANNEL),
    ).toMatchObject({ errorCode: "GUILD_UNAVAILABLE" });
  });

  it("rejects a deleted (uncached) channel", () => {
    expect(setup({ channel: null }).check(GUILD, CHANNEL)).toEqual({
      ok: false,
      errorCode: "CHANNEL_NOT_FOUND",
      retryable: false,
    });
  });

  it("rejects a channel of another guild or a DM", () => {
    expect(
      setup({ channel: { guildId: OTHER_GUILD } }).check(GUILD, CHANNEL),
    ).toMatchObject({ errorCode: "CHANNEL_NOT_IN_COMMUNITY" });
    expect(
      setup({ channel: { isDMBased: () => true } }).check(GUILD, CHANNEL),
    ).toMatchObject({ errorCode: "CHANNEL_NOT_IN_COMMUNITY" });
  });

  it("rejects non-sendable channel types", () => {
    for (const type of [
      ChannelType.GuildVoice,
      ChannelType.GuildForum,
      ChannelType.PublicThread,
    ]) {
      expect(setup({ channel: { type } }).check(GUILD, CHANNEL)).toMatchObject({
        errorCode: "CHANNEL_NOT_SENDABLE",
      });
    }
    expect(
      setup({ channel: { isTextBased: () => false } }).check(GUILD, CHANNEL),
    ).toMatchObject({ errorCode: "CHANNEL_NOT_SENDABLE" });
  });

  it("rejects missing permissions, also when they are unknown", () => {
    expect(setup({ allowed: false }).check(GUILD, CHANNEL)).toEqual({
      ok: false,
      errorCode: "MISSING_PERMISSIONS",
      retryable: false,
    });
    expect(
      setup({ channel: { permissionsFor: () => null } }).check(GUILD, CHANNEL),
    ).toMatchObject({ errorCode: "MISSING_PERMISSIONS" });
  });
});

describe("botCanSend", () => {
  const me = { id: "bot" };
  const channel = (over: Record<string, unknown> = {}) =>
    ({
      type: ChannelType.GuildText,
      guild: { members: { me } },
      permissionsFor: () => ({ has: () => true }),
      ...over,
    }) as never;

  it("is true/false from the permissions, requiring View Channel and Send Messages", () => {
    const has = vi.fn(() => true);
    expect(botCanSend(channel({ permissionsFor: () => ({ has }) }))).toBe(true);
    expect(has).toHaveBeenCalledWith([
      PermissionFlagsBits.ViewChannel,
      PermissionFlagsBits.SendMessages,
    ]);
    expect(
      botCanSend(channel({ permissionsFor: () => ({ has: () => false }) })),
    ).toBe(false);
  });

  it("is null when unknown or not applicable", () => {
    expect(
      botCanSend(channel({ guild: { members: { me: null } } })),
    ).toBeNull();
    expect(botCanSend(channel({ permissionsFor: () => null }))).toBeNull();
    expect(botCanSend(channel({ permissionsFor: undefined }))).toBeNull();
    expect(botCanSend(channel({ guild: undefined }))).toBeNull();
    expect(botCanSend(channel({ type: ChannelType.PublicThread }))).toBeNull();
  });
});

describe("channel handlers", () => {
  it("the directory carries botCanSend per channel", () => {
    const text = {
      id: "1",
      guildId: GUILD,
      name: "general",
      type: ChannelType.GuildText,
      guild: { members: { me: {} } },
      permissionsFor: () => ({ has: () => false }),
    };
    const client = {
      guilds: {
        cache: new Map([
          [GUILD, { channels: { cache: new Map([["1", text]]) } }],
        ]),
      },
    } as unknown as Client;
    expect(createChannelDirectory(client).channels(GUILD)).toEqual([
      { id: "1", guildId: GUILD, name: "general", type: 0, botCanSend: false },
    ]);
  });

  it("resyncs the guild on role updates and on the bot's own member update only", () => {
    const emitter = Object.assign(new EventEmitter(), { user: { id: "bot" } });
    const client = emitter as unknown as Client;
    const sync = {
      syncGuild: vi.fn(async () => undefined),
      syncAll: vi.fn(),
      upsert: vi.fn(),
      remove: vi.fn(),
    } satisfies ChannelSync;
    registerChannelHandlers(client, sync);

    emitter.emit("roleUpdate", {}, { guild: { id: GUILD } });
    emitter.emit(
      "guildMemberUpdate",
      {},
      { id: "someone", guild: { id: GUILD } },
    );
    expect(sync.syncGuild).toHaveBeenCalledTimes(1);
    emitter.emit(
      "guildMemberUpdate",
      {},
      { id: "bot", guild: { id: OTHER_GUILD } },
    );
    expect(sync.syncGuild).toHaveBeenLastCalledWith(OTHER_GUILD);
    expect(sync.syncGuild).toHaveBeenCalledTimes(2);
  });
});

describe("bot client", () => {
  it("disables REST retries (a retried send could post twice)", () => {
    const client = createBotClient();
    expect(client.options.rest?.retries).toBe(0);
    void client.destroy();
  });

  it("keeps exactly the Guilds + GuildMessages intents", () => {
    expect([...BOT_INTENTS].sort()).toEqual(
      [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages].sort(),
    );
    const client = createBotClient();
    expect(client.options.intents.bitfield).toBe(
      GatewayIntentBits.Guilds | GatewayIntentBits.GuildMessages,
    );
    void client.destroy();
  });
});
