import {
  DiscordAPIError,
  HTTPError,
  PermissionFlagsBits,
  RateLimitError,
  type Client,
} from "discord.js";
import { describe, expect, it, vi } from "vitest";
import {
  classifyReadError,
  classifyWriteError,
  createModerationDiscord,
} from "@/bot/handlers/moderation-discord";

const GUILD = "123456789012345678";
const BOT = "323456789012345678";
const TARGET = "223456789012345678";

const apiError = (status: number, code = 0) =>
  new DiscordAPIError({ message: "x", code }, code, status, "patch", "/x", {});
const rateLimit = () =>
  new RateLimitError({
    timeToReset: 1000,
    retryAfter: 1000,
    sublimitTimeout: 0,
    limit: 5,
    method: "patch",
    hash: "h",
    url: "u",
    route: "/guilds/:id/members/:id",
    majorParameter: "m",
    global: false,
    scope: "user",
  });
const abort = Object.assign(new Error("aborted"), { name: "AbortError" });
const bad = new HTTPError(502, "Bad Gateway", "patch", "/x", {});

describe("classifyWriteError", () => {
  it.each([
    ["429", apiError(429), "FAILED", "RATE_LIMITED", true],
    ["rate-limit rejection", rateLimit(), "FAILED", "RATE_LIMITED", true],
    ["403", apiError(403), "FAILED", "MISSING_PERMISSIONS", false],
    ["50013", apiError(403, 50013), "FAILED", "MISSING_PERMISSIONS", false],
    ["50001", apiError(403, 50001), "FAILED", "MISSING_PERMISSIONS", false],
    ["404", apiError(404), "FAILED", "MEMBER_NOT_FOUND", false],
    ["10007", apiError(404, 10007), "FAILED", "MEMBER_NOT_FOUND", false],
    ["other 4xx", apiError(400, 50035), "FAILED", "DISCORD_ERROR", false],
    ["5xx HTTPError", bad, "UNCERTAIN", "UNCONFIRMED", false],
    ["5xx DiscordAPIError", apiError(500), "UNCERTAIN", "UNCONFIRMED", false],
    ["timeout", abort, "UNCERTAIN", "UNCONFIRMED", false],
    [
      "network",
      new TypeError("fetch failed"),
      "UNCERTAIN",
      "UNCONFIRMED",
      false,
    ],
    ["non-error", "boom", "UNCERTAIN", "UNCONFIRMED", false],
  ])("%s", (_name, error, status, errorCode, retryable) => {
    expect(classifyWriteError(error)).toEqual({
      ok: false,
      status,
      errorCode,
      retryable,
    });
  });
});

describe("classifyReadError (nothing was written, so never UNCERTAIN)", () => {
  it.each([
    ["429", apiError(429), "RATE_LIMITED", true],
    ["10007", apiError(404, 10007), "MEMBER_NOT_FOUND", false],
    ["403", apiError(403), "MISSING_PERMISSIONS", false],
    ["other 4xx", apiError(400), "DISCORD_ERROR", false],
    ["5xx", bad, "GUILD_UNAVAILABLE", true],
    ["network", new TypeError("fetch failed"), "GUILD_UNAVAILABLE", true],
    ["timeout", abort, "GUILD_UNAVAILABLE", true],
  ])("%s", (_name, error, errorCode, retryable) => {
    expect(classifyReadError(error)).toEqual({
      ok: false,
      status: "FAILED",
      errorCode,
      retryable,
    });
  });
});

describe("createModerationDiscord", () => {
  function fakeClient(
    over: {
      guild?: object | null;
      me?: object | null;
      fetch?: () => Promise<unknown>;
      available?: boolean;
    } = {},
  ) {
    const guild =
      over.guild === null
        ? undefined
        : {
            available: over.available ?? true,
            ownerId: "999999999999999999",
            members: {
              me:
                over.me === null
                  ? null
                  : (over.me ?? {
                      id: BOT,
                      permissions: {
                        has: (bit: bigint) =>
                          bit === PermissionFlagsBits.ModerateMembers,
                      },
                      roles: { highest: { comparePositionTo: () => 1 } },
                    }),
              fetch: vi.fn(over.fetch ?? (async () => memberStub())),
            },
          };
    const client = {
      guilds: { cache: new Map(guild ? [[GUILD, guild]] : []) },
    } as unknown as Client;
    return {
      client,
      guild: guild as { members: { fetch: ReturnType<typeof vi.fn> } },
    };
  }

  function memberStub(over: Record<string, unknown> = {}) {
    return {
      id: TARGET,
      user: { username: "alice" },
      permissions: { has: () => false },
      roles: { highest: {} },
      communicationDisabledUntil: null,
      disableCommunicationUntil: vi.fn(async () => undefined),
      timeout: vi.fn(async () => undefined),
      ...over,
    };
  }

  it("guild(): the bot's seat and its Moderate Members bit, from the cache only", () => {
    expect(createModerationDiscord(fakeClient().client).guild(GUILD)).toEqual({
      botUserId: BOT,
      canModerateMembers: true,
    });
    const without = fakeClient({
      me: {
        id: BOT,
        permissions: { has: () => false },
      },
    });
    expect(createModerationDiscord(without.client).guild(GUILD)).toEqual({
      botUserId: BOT,
      canModerateMembers: false,
    });
  });

  it.each([
    ["unknown guild", { guild: null }],
    ["unavailable guild", { available: false }],
    ["own member not cached", { me: null }],
  ])("guild() is null for %s", (_n, over) => {
    expect(
      createModerationDiscord(fakeClient(over).client).guild(GUILD),
    ).toBeNull();
  });

  it("fetchMember: forced REST fetch, facts for the executor, no own-member = unavailable", async () => {
    const { client, guild } = fakeClient({
      fetch: async () =>
        memberStub({
          communicationDisabledUntil: new Date("2026-12-04T13:00:00.000Z"),
        }),
    });
    const result = await createModerationDiscord(client).fetchMember(
      GUILD,
      TARGET,
    );
    expect(guild.members.fetch).toHaveBeenCalledWith({
      user: TARGET,
      force: true,
    });
    expect(result).toMatchObject({
      ok: true,
      member: {
        username: "alice",
        isOwner: false,
        isAdministrator: false,
        botOutranks: true,
        timeoutUntil: new Date("2026-12-04T13:00:00.000Z"),
      },
    });

    expect(
      await createModerationDiscord(
        fakeClient({ guild: null }).client,
      ).fetchMember(GUILD, TARGET),
    ).toMatchObject({
      ok: false,
      errorCode: "GUILD_UNAVAILABLE",
      retryable: true,
    });
  });

  it("fetchMember: owner, administrator and equal/higher roles", async () => {
    const lower = vi.fn(() => -1);
    const { client } = fakeClient({
      me: {
        id: BOT,
        permissions: { has: () => true },
        roles: { highest: { comparePositionTo: lower } },
      },
      fetch: async () =>
        memberStub({
          id: "999999999999999999",
          permissions: { has: () => true },
        }),
    });
    const result = await createModerationDiscord(client).fetchMember(
      GUILD,
      TARGET,
    );
    expect(result).toMatchObject({
      ok: true,
      member: { isOwner: true, isAdministrator: true, botOutranks: false },
    });
    const same = fakeClient({
      me: {
        id: BOT,
        permissions: { has: () => true },
        roles: { highest: { comparePositionTo: () => 0 } },
      },
    });
    expect(
      await createModerationDiscord(same.client).fetchMember(GUILD, TARGET),
    ).toMatchObject({ ok: true, member: { botOutranks: false } });
  });

  it("fetchMember: classifies a read error and never throws", async () => {
    const { client } = fakeClient({
      fetch: async () => {
        throw apiError(404, 10007);
      },
    });
    expect(
      await createModerationDiscord(client).fetchMember(GUILD, TARGET),
    ).toEqual({
      ok: false,
      status: "FAILED",
      errorCode: "MEMBER_NOT_FOUND",
      retryable: false,
    });
  });

  it("setTimeout: disableCommunicationUntil to set, timeout(null) to clear, errors classified", async () => {
    const stub = memberStub();
    const { client } = fakeClient({ fetch: async () => stub });
    const looked = await createModerationDiscord(client).fetchMember(
      GUILD,
      TARGET,
    );
    if (!looked.ok) throw new Error("expected a member");
    const until = new Date("2026-12-04T13:00:00.000Z");
    expect(await looked.member.setTimeout(until, "r")).toEqual({ ok: true });
    expect(stub.disableCommunicationUntil).toHaveBeenCalledWith(until, "r");
    expect(await looked.member.setTimeout(null, "r2")).toEqual({ ok: true });
    expect(stub.timeout).toHaveBeenCalledWith(null, "r2");

    stub.disableCommunicationUntil.mockRejectedValueOnce(bad);
    expect(await looked.member.setTimeout(until, "r")).toMatchObject({
      ok: false,
      status: "UNCERTAIN",
      errorCode: "UNCONFIRMED",
    });
    stub.timeout.mockRejectedValueOnce(apiError(403, 50013));
    expect(await looked.member.setTimeout(null, "r")).toMatchObject({
      ok: false,
      status: "FAILED",
      errorCode: "MISSING_PERMISSIONS",
    });
  });
});
