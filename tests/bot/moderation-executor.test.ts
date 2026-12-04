import { describe, expect, it, vi } from "vitest";
import {
  checkMemberRules,
  createModerationExecutor,
  discordReason,
  RETRY_DELAY_MS,
  STALE_RUNNING_MS,
  wasApplied,
  type Failure,
  type MemberLookup,
  type ModerationDiscord,
  type TargetMember,
} from "@/bot/services/moderation-executor";
import type {
  CaseRow,
  ModerationRepository,
} from "@/bot/services/moderation-repository";
import type { Logger } from "@/bot/services/logger";
import {
  MAX_MODERATION_ATTEMPTS,
  MODERATION_REQUEST_TTL_MS,
} from "@/lib/moderation";

const NOW = new Date("2026-12-04T12:00:00.000Z");
const GUILD = "123456789012345678";
const TARGET = "223456789012345678";
const BOT = "323456789012345678";
const SECRET_REASON = "very private reason text";
const SECRET_NAME = "secret-username";

const row = (over: Partial<CaseRow> = {}): CaseRow => ({
  id: "c1",
  communityId: "com1",
  guildId: GUILD,
  requestId: "7c9e6679-7425-40de-944b-e07fc1f90ae7",
  actionType: "TIMEOUT",
  targetDiscordId: TARGET,
  reason: SECRET_REASON,
  durationSeconds: 3600,
  status: "PENDING",
  attempts: 0,
  timeoutUntil: null,
  createdAt: NOW,
  updatedAt: NOW,
  ...over,
});

function setup(
  rows: CaseRow[] = [row()],
  over: {
    allowed?: boolean;
    guild?: ReturnType<ModerationDiscord["guild"]>;
  } = {},
) {
  const logs: Array<{ event: string; fields?: Record<string, unknown> }> = [];
  const log = (event: string, fields?: Record<string, unknown>) => {
    logs.push({ event, fields });
  };
  const logger: Logger = {
    debug: () => undefined,
    info: log,
    warn: log,
    error: log,
  };
  const order: string[] = [];
  const member = {
    username: SECRET_NAME,
    isOwner: false,
    isAdministrator: false,
    botOutranks: true,
    timeoutUntil: null,
    setTimeout: vi.fn<TargetMember["setTimeout"]>(async () => {
      order.push("setTimeout");
      return { ok: true };
    }),
  } satisfies TargetMember as TargetMember;
  const repository = {
    listCandidates: vi.fn<ModerationRepository["listCandidates"]>(
      async () => rows,
    ),
    listStaleRunning: vi.fn<ModerationRepository["listStaleRunning"]>(
      async () => [],
    ),
    listUnverified: vi.fn<ModerationRepository["listUnverified"]>(
      async () => [],
    ),
    claim: vi.fn<ModerationRepository["claim"]>(async () => true),
    recordTimeoutUntil: vi.fn<ModerationRepository["recordTimeoutUntil"]>(
      async () => {
        order.push("recordTimeoutUntil");
        return true;
      },
    ),
    complete: vi.fn<ModerationRepository["complete"]>(async () => true),
    recordVerification: vi.fn<ModerationRepository["recordVerification"]>(
      async () => true,
    ),
  };
  const discord = {
    guild: vi.fn<ModerationDiscord["guild"]>(() =>
      over.guild === undefined
        ? { botUserId: BOT, canModerateMembers: true }
        : over.guild,
    ),
    fetchMember: vi.fn<ModerationDiscord["fetchMember"]>(
      async (): Promise<MemberLookup> => ({ ok: true, member }),
    ),
  };
  const executor = createModerationExecutor({
    repository,
    discord,
    allowlist: {
      ids: [GUILD],
      has: (id) => (over.allowed ?? true) && id === GUILD,
    },
    logger,
    now: () => NOW,
  });
  const lastCompletion = () => repository.complete.mock.calls.at(-1)?.[2];
  return { executor, repository, discord, member, logs, order, lastCompletion };
}

const failed = (errorCode: string, retryable = false, outcome = "failed") =>
  expect.objectContaining({
    status: "FAILED",
    errorCode,
    retryable,
    outcome,
  });

describe("pure helpers", () => {
  const member = (over: Partial<TargetMember> = {}): TargetMember => ({
    username: "u",
    isOwner: false,
    isAdministrator: false,
    botOutranks: true,
    timeoutUntil: null,
    setTimeout: async () => ({ ok: true }),
    ...over,
  });

  it("checkMemberRules: owner, then admin, then hierarchy", () => {
    expect(checkMemberRules(member())).toBeNull();
    expect(
      checkMemberRules(
        member({ isOwner: true, isAdministrator: true, botOutranks: false }),
      )?.errorCode,
    ).toBe("TARGET_IS_OWNER");
    expect(
      checkMemberRules(member({ isAdministrator: true, botOutranks: false }))
        ?.errorCode,
    ).toBe("TARGET_IS_ADMIN");
    expect(checkMemberRules(member({ botOutranks: false }))?.errorCode).toBe(
      "ROLE_HIERARCHY",
    );
  });

  it("wasApplied: within 1 s of the recorded end, REMOVE = not timed out", () => {
    const until = new Date("2026-12-04T13:00:00.000Z");
    const near = new Date(until.getTime() + 1000);
    const far = new Date(until.getTime() + 1001);
    expect(wasApplied("TIMEOUT", until, near, NOW)).toBe(true);
    expect(wasApplied("TIMEOUT", until, far, NOW)).toBe(false);
    expect(wasApplied("TIMEOUT", until, null, NOW)).toBe(false);
    expect(wasApplied("TIMEOUT", null, near, NOW)).toBeNull();
    expect(wasApplied("TIMEOUT_REMOVE", null, null, NOW)).toBe(true);
    expect(
      wasApplied("TIMEOUT_REMOVE", null, new Date(NOW.getTime() - 1), NOW),
    ).toBe(true);
    expect(wasApplied("TIMEOUT_REMOVE", null, until, NOW)).toBe(false);
    expect(wasApplied("WARN", null, near, NOW)).toBeNull();
  });

  it("discordReason links the case and is capped at 512", () => {
    expect(discordReason("c1", "spam")).toBe("NEXUS case c1: spam");
    expect(discordReason("c1", "x".repeat(600))).toHaveLength(512);
  });
});

describe("moderation executor: actions", () => {
  it("WARN: no Discord write, SUCCEEDED with the username, no timeout checks", async () => {
    const { executor, member, repository, lastCompletion, discord } = setup(
      [row({ actionType: "WARN", durationSeconds: null })],
      { guild: { botUserId: BOT, canModerateMembers: false } },
    );
    member.isAdministrator = true; // irrelevant for a warning
    member.botOutranks = false;
    const summary = await executor.runOnce();
    expect(summary).toMatchObject({ processed: 1, succeeded: 1 });
    expect(discord.fetchMember).toHaveBeenCalledWith(GUILD, TARGET);
    expect(member.setTimeout).not.toHaveBeenCalled();
    expect(repository.recordTimeoutUntil).not.toHaveBeenCalled();
    expect(lastCompletion()).toMatchObject({
      status: "SUCCEEDED",
      outcome: "recorded",
      targetUsername: SECRET_NAME,
    });
  });

  it("TIMEOUT: stores timeoutUntil BEFORE the write, then SUCCEEDED", async () => {
    const { executor, repository, member, order, lastCompletion } = setup();
    await executor.runOnce();
    const until = new Date(NOW.getTime() + 3600 * 1000);
    expect(order).toEqual(["recordTimeoutUntil", "setTimeout"]);
    expect(repository.recordTimeoutUntil).toHaveBeenCalledWith(
      "c1",
      until,
      NOW,
    );
    expect(member.setTimeout).toHaveBeenCalledWith(
      until,
      `NEXUS case c1: ${SECRET_REASON}`,
    );
    expect(repository.claim).toHaveBeenCalledWith(
      "c1",
      "PENDING",
      expect.anything(),
      NOW,
    );
    expect(lastCompletion()).toMatchObject({
      status: "SUCCEEDED",
      outcome: "applied",
    });
  });

  it("TIMEOUT_REMOVE: clears a live timeout", async () => {
    const { executor, member, lastCompletion } = setup([
      row({ actionType: "TIMEOUT_REMOVE", durationSeconds: null }),
    ]);
    member.timeoutUntil = new Date(NOW.getTime() + 60_000);
    await executor.runOnce();
    expect(member.setTimeout).toHaveBeenCalledWith(null, expect.any(String));
    expect(lastCompletion()).toMatchObject({
      status: "SUCCEEDED",
      outcome: "applied",
    });
  });

  it.each([
    ["no timeout", null],
    ["expired timeout", new Date(NOW.getTime() - 1000)],
  ])(
    "TIMEOUT_REMOVE with %s: SUCCEEDED without a Discord write",
    async (_n, until) => {
      const { executor, member, lastCompletion } = setup([
        row({ actionType: "TIMEOUT_REMOVE", durationSeconds: null }),
      ]);
      member.timeoutUntil = until;
      await executor.runOnce();
      expect(member.setTimeout).not.toHaveBeenCalled();
      expect(lastCompletion()).toMatchObject({
        status: "SUCCEEDED",
        outcome: "already_not_timed_out",
      });
      expect(lastCompletion()?.errorCode).toBeUndefined();
    },
  );
});

describe("moderation executor: checks before any write", () => {
  const noWrite = (s: ReturnType<typeof setup>) => {
    expect(s.member.setTimeout).not.toHaveBeenCalled();
    expect(s.repository.recordTimeoutUntil).not.toHaveBeenCalled();
  };

  it("missing member", async () => {
    const s = setup();
    s.discord.fetchMember.mockResolvedValue({
      ok: false,
      status: "FAILED",
      errorCode: "MEMBER_NOT_FOUND",
      retryable: false,
    });
    await s.executor.runOnce();
    expect(s.lastCompletion()).toEqual(failed("MEMBER_NOT_FOUND"));
    noWrite(s);
  });

  it("a network error reading the member is FAILED retryable (nothing written)", async () => {
    const s = setup();
    s.discord.fetchMember.mockRejectedValue(new Error("boom"));
    await s.executor.runOnce();
    expect(s.lastCompletion()).toEqual(failed("GUILD_UNAVAILABLE", true));
    noWrite(s);
  });

  it("missing ModerateMembers fails TIMEOUT and TIMEOUT_REMOVE", async () => {
    for (const actionType of ["TIMEOUT", "TIMEOUT_REMOVE"] as const) {
      const s = setup([row({ actionType })], {
        guild: { botUserId: BOT, canModerateMembers: false },
      });
      await s.executor.runOnce();
      expect(s.lastCompletion()).toEqual(failed("MISSING_PERMISSIONS"));
      expect(s.discord.fetchMember).not.toHaveBeenCalled();
      noWrite(s);
    }
  });

  it("guild not available: FAILED retryable", async () => {
    const s = setup([row()], { guild: null });
    await s.executor.runOnce();
    expect(s.lastCompletion()).toEqual(failed("GUILD_UNAVAILABLE", true));
    expect(s.discord.fetchMember).not.toHaveBeenCalled();
  });

  it.each([
    ["role hierarchy", { botOutranks: false }, "ROLE_HIERARCHY"],
    ["owner", { isOwner: true }, "TARGET_IS_OWNER"],
    ["administrator", { isAdministrator: true }, "TARGET_IS_ADMIN"],
  ] as const)("%s", async (_n, patch, code) => {
    const s = setup();
    Object.assign(s.member, patch);
    await s.executor.runOnce();
    expect(s.lastCompletion()).toEqual(failed(code));
    noWrite(s);
  });

  it("the bot itself is never a target (no member fetch)", async () => {
    const s = setup([row({ targetDiscordId: BOT })]);
    await s.executor.runOnce();
    expect(s.lastCompletion()).toEqual(failed("TARGET_IS_BOT_SELF"));
    expect(s.discord.fetchMember).not.toHaveBeenCalled();
  });

  it("a guild outside the allowlist is FAILED GUILD_NOT_ALLOWED, never claimed or touched", async () => {
    const s = setup([row()], { allowed: false });
    await s.executor.runOnce();
    expect(s.lastCompletion()).toEqual(failed("GUILD_NOT_ALLOWED"));
    expect(s.repository.complete).toHaveBeenCalledWith(
      expect.anything(),
      "PENDING",
      expect.anything(),
      NOW,
    );
    expect(s.repository.claim).not.toHaveBeenCalled();
    expect(s.discord.guild).not.toHaveBeenCalled();
    expect(s.discord.fetchMember).not.toHaveBeenCalled();
  });

  it.each([
    ["bad action", { actionType: "BAN" as never }],
    ["bad target id", { targetDiscordId: "abc" }],
    ["short reason", { reason: "x" }],
    ["TIMEOUT without duration", { durationSeconds: null }],
    ["duration out of range", { durationSeconds: 5 }],
    ["bad request id", { requestId: "nope" }],
  ])(
    "invalid row (%s): FAILED INVALID_REQUEST, no Discord call",
    async (_n, patch) => {
      const s = setup([row(patch)]);
      await s.executor.runOnce();
      expect(s.lastCompletion()).toEqual(failed("INVALID_REQUEST"));
      expect(s.discord.fetchMember).not.toHaveBeenCalled();
      noWrite(s);
    },
  );

  it("an expired PENDING request is FAILED REQUEST_EXPIRED without any Discord call", async () => {
    const old = new Date(NOW.getTime() - MODERATION_REQUEST_TTL_MS - 1);
    const s = setup([row({ createdAt: old })]);
    await s.executor.runOnce();
    expect(s.lastCompletion()).toEqual(
      failed("REQUEST_EXPIRED", false, "expired"),
    );
    expect(s.repository.claim).not.toHaveBeenCalled();
    expect(s.discord.guild).not.toHaveBeenCalled();
    expect(s.discord.fetchMember).not.toHaveBeenCalled();
  });

  it("a PENDING request right at the TTL still runs (e.g. after a restart)", async () => {
    const edge = new Date(NOW.getTime() - MODERATION_REQUEST_TTL_MS);
    const s = setup([row({ createdAt: edge })]);
    await s.executor.runOnce();
    expect(s.lastCompletion()).toMatchObject({ status: "SUCCEEDED" });
  });

  it("does nothing when the claim is lost to another process", async () => {
    const s = setup();
    s.repository.claim.mockResolvedValue(false);
    expect(await s.executor.runOnce()).toMatchObject({ processed: 0 });
    expect(s.discord.guild).not.toHaveBeenCalled();
    expect(s.repository.complete).not.toHaveBeenCalled();
  });
});

describe("moderation executor: Discord write outcomes", () => {
  const writeFails = (failure: Failure) => {
    const s = setup();
    s.member.setTimeout = vi.fn(async () => failure);
    return s;
  };

  it("429: FAILED RATE_LIMITED retryable", async () => {
    const s = writeFails({
      ok: false,
      status: "FAILED",
      errorCode: "RATE_LIMITED",
      retryable: true,
    });
    expect(await s.executor.runOnce()).toMatchObject({ failed: 1 });
    expect(s.lastCompletion()).toEqual(failed("RATE_LIMITED", true));
  });

  it("5xx / network: UNCERTAIN UNCONFIRMED, not retryable", async () => {
    const s = writeFails({
      ok: false,
      status: "UNCERTAIN",
      errorCode: "UNCONFIRMED",
      retryable: false,
    });
    expect(await s.executor.runOnce()).toMatchObject({ uncertain: 1 });
    expect(s.lastCompletion()).toMatchObject({
      status: "UNCERTAIN",
      errorCode: "UNCONFIRMED",
      retryable: false,
      outcome: "unconfirmed",
    });
  });

  it("an adapter that throws on the write is UNCERTAIN, never FAILED", async () => {
    const s = setup();
    s.member.setTimeout = vi.fn(async () => {
      throw new Error("surprise");
    });
    await s.executor.runOnce();
    expect(s.lastCompletion()).toMatchObject({
      status: "UNCERTAIN",
      errorCode: "UNCONFIRMED",
    });
  });

  it("an UNCERTAIN case is never picked up again (only PENDING and due retries are candidates)", async () => {
    const s = setup([]);
    await s.executor.runOnce();
    expect(s.repository.listCandidates).toHaveBeenCalledTimes(1);
    expect(s.discord.fetchMember).not.toHaveBeenCalled();
  });
});

describe("moderation executor: retries", () => {
  it("re-claims a retryable FAILED case with the attempt bound and delay", async () => {
    const s = setup([row({ status: "FAILED", attempts: 1 })]);
    await s.executor.runOnce();
    expect(s.repository.listCandidates).toHaveBeenCalledWith(
      {
        maxAttempts: MAX_MODERATION_ATTEMPTS,
        retryBefore: new Date(NOW.getTime() - RETRY_DELAY_MS),
      },
      expect.any(Number),
    );
    expect(s.repository.claim).toHaveBeenCalledWith(
      "c1",
      "FAILED",
      expect.anything(),
      NOW,
    );
    expect(s.lastCompletion()).toMatchObject({ status: "SUCCEEDED" });
  });

  it("a FAILED retry whose guild left the allowlist stays FAILED, never claimed", async () => {
    const s = setup([row({ status: "FAILED", attempts: 1 })], {
      allowed: false,
    });
    await s.executor.runOnce();
    expect(s.repository.claim).not.toHaveBeenCalled();
    expect(s.repository.complete).toHaveBeenCalledWith(
      expect.anything(),
      "FAILED",
      failed("GUILD_NOT_ALLOWED"),
      NOW,
    );
  });

  it("a lost retry claim (e.g. a newer request for the member) does nothing", async () => {
    const s = setup([row({ status: "FAILED", attempts: 1 })]);
    s.repository.claim.mockResolvedValue(false);
    await s.executor.runOnce();
    expect(s.discord.fetchMember).not.toHaveBeenCalled();
  });
});

describe("moderation executor: restart recovery", () => {
  it("a stale RUNNING case becomes UNCERTAIN INTERRUPTED without touching Discord", async () => {
    const s = setup([]);
    s.repository.listStaleRunning.mockResolvedValue([
      row({ status: "RUNNING", attempts: 1 }),
    ]);
    expect(await s.executor.runOnce()).toMatchObject({ uncertain: 1 });
    expect(s.repository.listStaleRunning).toHaveBeenCalledWith(
      new Date(NOW.getTime() - STALE_RUNNING_MS),
      expect.any(Number),
    );
    expect(s.repository.complete).toHaveBeenCalledWith(
      expect.objectContaining({ id: "c1" }),
      "RUNNING",
      {
        status: "UNCERTAIN",
        retryable: false,
        errorCode: "INTERRUPTED",
        outcome: "interrupted",
        staleBefore: new Date(NOW.getTime() - STALE_RUNNING_MS),
      },
      NOW,
    );
    expect(s.discord.fetchMember).not.toHaveBeenCalled();
  });

  it("a stale RUNNING case that someone else already finished is left alone", async () => {
    const s = setup([]);
    s.repository.listStaleRunning.mockResolvedValue([
      row({ status: "RUNNING" }),
    ]);
    s.repository.complete.mockResolvedValue(false);
    expect(await s.executor.runOnce()).toMatchObject({
      uncertain: 0,
      processed: 0,
    });
  });

  it("PENDING after a restart is simply processed", async () => {
    const s = setup([row({ createdAt: new Date(NOW.getTime() - 60_000) })]);
    await s.executor.runOnce();
    expect(s.lastCompletion()).toMatchObject({ status: "SUCCEEDED" });
  });
});

describe("moderation executor: verification of UNCERTAIN cases", () => {
  const uncertain = (over: Partial<CaseRow> = {}) =>
    row({
      status: "UNCERTAIN",
      attempts: 1,
      timeoutUntil: new Date("2026-12-04T13:00:00.000Z"),
      ...over,
    });
  const verifying = (rows: CaseRow[]) => {
    const s = setup([]);
    s.repository.listUnverified.mockResolvedValue(rows);
    return s;
  };

  it("applied: TIMEOUT whose member end matches the recorded one", async () => {
    const s = verifying([uncertain()]);
    s.member.timeoutUntil = new Date("2026-12-04T13:00:00.500Z");
    expect(await s.executor.runOnce()).toMatchObject({ verified: 1 });
    expect(s.repository.recordVerification).toHaveBeenCalledWith(
      expect.objectContaining({ id: "c1" }),
      true,
      "applied",
      NOW,
    );
    expect(s.member.setTimeout).not.toHaveBeenCalled();
  });

  it("not applied: stays UNCERTAIN with verifiedAt only; never re-executes", async () => {
    const s = verifying([uncertain()]);
    s.member.timeoutUntil = null;
    await s.executor.runOnce();
    expect(s.repository.recordVerification).toHaveBeenCalledWith(
      expect.anything(),
      false,
      "not_applied",
      NOW,
    );
    expect(s.member.setTimeout).not.toHaveBeenCalled();
    expect(s.repository.claim).not.toHaveBeenCalled();
  });

  it("TIMEOUT_REMOVE applied iff the member is no longer timed out", async () => {
    const s = verifying([
      uncertain({ actionType: "TIMEOUT_REMOVE", timeoutUntil: null }),
    ]);
    await s.executor.runOnce();
    expect(s.repository.recordVerification).toHaveBeenCalledWith(
      expect.anything(),
      true,
      "applied",
      NOW,
    );
  });

  it("TIMEOUT without a recorded end cannot be verified: no Discord read", async () => {
    const s = verifying([uncertain({ timeoutUntil: null })]);
    await s.executor.runOnce();
    expect(s.discord.fetchMember).not.toHaveBeenCalled();
    expect(s.repository.recordVerification).toHaveBeenCalledWith(
      expect.anything(),
      false,
      "unverifiable",
      NOW,
    );
  });

  it("member gone: recorded as not applied; a transient read error is retried later", async () => {
    const s = verifying([uncertain()]);
    s.discord.fetchMember.mockResolvedValueOnce({
      ok: false,
      status: "FAILED",
      errorCode: "MEMBER_NOT_FOUND",
      retryable: false,
    });
    await s.executor.runOnce();
    expect(s.repository.recordVerification).toHaveBeenCalledWith(
      expect.anything(),
      false,
      "member_not_found",
      NOW,
    );

    const t = verifying([uncertain()]);
    t.discord.fetchMember.mockResolvedValueOnce({
      ok: false,
      status: "FAILED",
      errorCode: "RATE_LIMITED",
      retryable: true,
    });
    expect(await t.executor.runOnce()).toMatchObject({ verified: 0 });
    expect(t.repository.recordVerification).not.toHaveBeenCalled();
  });

  it("only allowlisted guilds are read; the repository is asked for those only", async () => {
    const s = verifying([uncertain()]);
    const blocked = setup([], { allowed: false });
    blocked.repository.listUnverified.mockResolvedValue([uncertain()]);
    await blocked.executor.runOnce();
    expect(blocked.discord.fetchMember).not.toHaveBeenCalled();
    expect(blocked.repository.recordVerification).not.toHaveBeenCalled();
    await s.executor.runOnce();
    expect(s.repository.listUnverified).toHaveBeenCalledWith(
      [GUILD],
      expect.any(Number),
    );
  });
});

describe("moderation executor: logging and scheduling", () => {
  it("logs ids, action, status and error code, never the reason or the username", async () => {
    const s = setup();
    await s.executor.runOnce();
    const failing = setup();
    failing.member.isAdministrator = true;
    await failing.executor.runOnce();
    const all = JSON.stringify([...s.logs, ...failing.logs]);
    expect(all).toContain("moderation_case_finished");
    expect(all).toContain("TARGET_IS_ADMIN");
    expect(all).not.toContain(SECRET_REASON);
    expect(all).not.toContain(SECRET_NAME);
    expect(
      s.logs.find((l) => l.event === "moderation_case_finished")?.fields,
    ).toEqual({
      caseId: "c1",
      communityId: "com1",
      actionType: "TIMEOUT",
      status: "SUCCEEDED",
      errorCode: null,
      attempts: 1,
    });
  });

  it("a thrown database error is logged by name and code only, and does not stop the pass", async () => {
    const s = setup([row({ id: "c1" }), row({ id: "c2" })]);
    s.repository.claim
      .mockRejectedValueOnce(
        Object.assign(new Error(`failed near ${SECRET_REASON}`), {
          code: "P2024",
        }),
      )
      .mockResolvedValue(true);
    const summary = await s.executor.runOnce();
    expect(summary).toMatchObject({ errors: 1, succeeded: 1 });
    const logged = JSON.stringify(s.logs);
    expect(logged).toContain("moderation_case_error");
    expect(logged).toContain("P2024");
    expect(logged).not.toContain(SECRET_REASON);
  });

  it("is quiet when nothing happens, single-flight, and stop waits for the pass", async () => {
    const idle = setup([]);
    await idle.executor.runOnce();
    expect(idle.logs).toEqual([]);

    let release!: () => void;
    const s = setup();
    s.repository.claim.mockImplementation(
      () => new Promise((resolve) => (release = () => resolve(true))),
    );
    const first = s.executor.runOnce();
    expect(await s.executor.runOnce()).toBeNull();
    await vi.waitFor(() => expect(s.repository.claim).toHaveBeenCalled());
    let stopped = false;
    const stopping = s.executor.stop().then(() => (stopped = true));
    await Promise.resolve();
    expect(stopped).toBe(false);
    release();
    await first;
    await stopping;
    expect(stopped).toBe(true);
    expect(await s.executor.runOnce()).toBeNull();
  });
});
