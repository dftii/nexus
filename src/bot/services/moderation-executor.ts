import {
  MAX_MODERATION_ATTEMPTS,
  moderationRequestSchema,
  MODERATION_REQUEST_TTL_MS,
  type ModerationAction,
  type ModerationErrorCode,
} from "@/lib/moderation";
import type { Allowlist } from "./allowlist";
import { describeError, type Logger } from "./logger";
import type {
  CaseRow,
  Completion,
  ModerationRepository,
  RetryPolicy,
} from "./moderation-repository";

export const MODERATION_INTERVAL_MS = 5 * 1000;
/** A RUNNING case untouched this long belongs to a dead process. */
export const STALE_RUNNING_MS = 2 * 60 * 1000;
/** A retryable FAILED case waits this long before its next try. */
export const RETRY_DELAY_MS = 30 * 1000;
const BATCH_SIZE = 5;
/** Discord rounds timestamps; "same end" means within this. */
const VERIFY_TOLERANCE_MS = 1000;
const STOP_TIMEOUT_MS = 10_000;

export type Failure = {
  ok: false;
  /** FAILED: Discord answered or nothing was sent. UNCERTAIN: no answer. */
  status: "FAILED" | "UNCERTAIN";
  errorCode: ModerationErrorCode;
  retryable: boolean;
};
export type ReadFailure = Failure & { status: "FAILED" };

/** What the bot can see of its own seat in the guild (Gateway cache only). */
export interface GuildState {
  botUserId: string;
  canModerateMembers: boolean;
}

export interface TargetMember {
  /** Display only: stored on the case, never logged. */
  username: string;
  isOwner: boolean;
  isAdministrator: boolean;
  /** The bot's highest role is strictly above the member's highest role. */
  botOutranks: boolean;
  /** Raw `communication_disabled_until` (may already be in the past). */
  timeoutUntil: Date | null;
  /** The ONLY Discord write: set (Date) or clear (null) the timeout. Never throws. */
  setTimeout(
    until: Date | null,
    reason: string,
  ): Promise<{ ok: true } | Failure>;
}

export type MemberLookup = { ok: true; member: TargetMember } | ReadFailure;

/** Port over discord.js. `fetchMember` is a REST read (no GuildMembers intent). */
export interface ModerationDiscord {
  /** Null = guild not cached, unavailable, or own member unknown. */
  guild(guildId: string): GuildState | null;
  fetchMember(guildId: string, userId: string): Promise<MemberLookup>;
}

const failure = (
  errorCode: ModerationErrorCode,
  retryable = false,
): ReadFailure => ({ ok: false, status: "FAILED", errorCode, retryable });

const isTimedOut = (until: Date | null, now: Date): until is Date =>
  until !== null && until.getTime() > now.getTime();

/** Owner / Administrator / role hierarchy: what Discord would refuse anyway. */
export function checkMemberRules(member: TargetMember): ReadFailure | null {
  if (member.isOwner) return failure("TARGET_IS_OWNER");
  if (member.isAdministrator) return failure("TARGET_IS_ADMIN");
  if (!member.botOutranks) return failure("ROLE_HIERARCHY");
  return null;
}

/** Was an unconfirmed TIMEOUT / TIMEOUT_REMOVE applied? Null = cannot tell. */
export function wasApplied(
  action: ModerationAction,
  recordedUntil: Date | null,
  memberUntil: Date | null,
  now: Date,
): boolean | null {
  if (action === "TIMEOUT_REMOVE") return !isTimedOut(memberUntil, now);
  if (action !== "TIMEOUT" || !recordedUntil) return null;
  return (
    memberUntil !== null &&
    Math.abs(memberUntil.getTime() - recordedUntil.getTime()) <=
      VERIFY_TOLERANCE_MS
  );
}

/** Discord's audit-log reason: links the entry back to the NEXUS case. */
export const discordReason = (caseId: string, reason: string) =>
  `NEXUS case ${caseId}: ${reason}`.slice(0, 512);

export interface RunSummary {
  processed: number;
  succeeded: number;
  failed: number;
  uncertain: number;
  verified: number;
  /** Cases whose handling threw (database errors); retried next pass. */
  errors: number;
  durationMs: number;
}

export interface ModerationExecutor {
  /** Pass now, then one every interval. Idempotent. */
  start(): void;
  /** Stop the timer and wait (bounded) for the pass in flight. */
  stop(timeoutMs?: number): Promise<void>;
  /** One full pass. `null` when skipped (a pass is in flight, or stopped). */
  runOnce(): Promise<RunSummary | null>;
}

type Outcome = "skipped" | "succeeded" | "failed" | "uncertain";

/**
 * Executes the moderation cases the web app queued (PENDING). The database is
 * the source of truth: conditional updates decide who may act, so overlapping
 * passes, two bot processes or a restart can not act twice. A request that
 * might have reached Discord and was not confirmed is UNCERTAIN and is never
 * re-executed; it is only read back (read-only) to find out. Logs carry case,
 * community, action, status and error code only: never the reason, usernames,
 * tokens or message content.
 */
export function createModerationExecutor(deps: {
  repository: ModerationRepository;
  discord: ModerationDiscord;
  allowlist: Pick<Allowlist, "has" | "ids">;
  logger: Logger;
  now?: () => Date;
  intervalMs?: number;
}): ModerationExecutor {
  const { repository, discord, allowlist, logger } = deps;
  const now = deps.now ?? (() => new Date());
  const intervalMs = deps.intervalMs ?? MODERATION_INTERVAL_MS;
  let timer: ReturnType<typeof setInterval> | undefined;
  let inFlight: Promise<RunSummary | null> | null = null;
  let stopped = false;

  const policy = (): RetryPolicy => ({
    maxAttempts: MAX_MODERATION_ATTEMPTS,
    retryBefore: new Date(now().getTime() - RETRY_DELAY_MS),
  });

  const finish = async (
    c: CaseRow,
    from: "PENDING" | "RUNNING" | "FAILED",
    completion: Completion,
    attempts: number,
  ): Promise<Outcome> => {
    if (!(await repository.complete(c, from, completion, now()))) {
      return "skipped";
    }
    logger.info("moderation_case_finished", {
      caseId: c.id,
      communityId: c.communityId,
      actionType: c.actionType,
      status: completion.status,
      errorCode: completion.errorCode ?? null,
      attempts,
    });
    return completion.status === "SUCCEEDED"
      ? "succeeded"
      : completion.status === "FAILED"
        ? "failed"
        : "uncertain";
  };

  /** A claimed (RUNNING) case: checks -> action -> result. */
  const execute = async (c: CaseRow, attempts: number): Promise<Outcome> => {
    const seen: { username?: string } = {};
    // A failure before any Discord write: nothing happened, the code decides retry.
    const stop = (errorCode: ModerationErrorCode, retryable: boolean) =>
      finish(
        c,
        "RUNNING",
        {
          status: "FAILED",
          retryable,
          errorCode,
          outcome: "failed",
          targetUsername: seen.username,
        },
        attempts,
      );

    const parsed = moderationRequestSchema.safeParse({
      requestId: c.requestId,
      actionType: c.actionType,
      targetDiscordId: c.targetDiscordId,
      reason: c.reason,
      durationSeconds: c.durationSeconds ?? undefined,
    });
    if (!parsed.success) return stop("INVALID_REQUEST", false);
    const request = parsed.data;

    const guild = discord.guild(c.guildId);
    if (!guild) return stop("GUILD_UNAVAILABLE", true);
    if (request.actionType !== "WARN" && !guild.canModerateMembers) {
      return stop("MISSING_PERMISSIONS", false);
    }
    if (request.targetDiscordId === guild.botUserId) {
      return stop("TARGET_IS_BOT_SELF", false);
    }

    let lookup: MemberLookup;
    try {
      lookup = await discord.fetchMember(c.guildId, request.targetDiscordId);
    } catch {
      // A read: nothing was written, so it is safe to try again later.
      lookup = failure("GUILD_UNAVAILABLE", true);
    }
    if (!lookup.ok) return stop(lookup.errorCode, lookup.retryable);
    const { member } = lookup;
    seen.username = member.username;

    const done = (outcome: string) =>
      finish(
        c,
        "RUNNING",
        {
          status: "SUCCEEDED",
          retryable: false,
          outcome,
          targetUsername: seen.username,
        },
        attempts,
      );

    if (request.actionType === "WARN") return done("recorded");

    const refused = checkMemberRules(member);
    if (refused) return stop(refused.errorCode, false);

    const reason = discordReason(c.id, request.reason);
    let until: Date | null = null;
    if (request.actionType === "TIMEOUT") {
      until = new Date(now().getTime() + request.durationSeconds * 1000);
      // Stored BEFORE the write: it is what lets a later read-back verify it.
      if (!(await repository.recordTimeoutUntil(c.id, until, now()))) {
        return "skipped";
      }
    } else if (!isTimedOut(member.timeoutUntil, now())) {
      return done("already_not_timed_out");
    }

    let result: Awaited<ReturnType<TargetMember["setTimeout"]>>;
    try {
      result = await member.setTimeout(until, reason);
    } catch {
      // The adapter should classify; if it throws we know nothing.
      result = {
        ok: false,
        status: "UNCERTAIN",
        errorCode: "UNCONFIRMED",
        retryable: false,
      };
    }
    if (result.ok) return done("applied");
    return finish(
      c,
      "RUNNING",
      {
        status: result.status,
        retryable: result.retryable,
        errorCode: result.errorCode,
        outcome: result.status === "FAILED" ? "failed" : "unconfirmed",
        targetUsername: seen.username,
      },
      attempts,
    );
  };

  /** PENDING / retryable FAILED -> expiry, allowlist, claim, execute. */
  const processCandidate = async (c: CaseRow): Promise<Outcome> => {
    const from = c.status === "PENDING" ? "PENDING" : "FAILED";
    const at = now();
    if (
      from === "PENDING" &&
      at.getTime() - c.createdAt.getTime() > MODERATION_REQUEST_TTL_MS
    ) {
      return finish(
        c,
        "PENDING",
        {
          status: "FAILED",
          retryable: false,
          errorCode: "REQUEST_EXPIRED",
          outcome: "expired",
        },
        c.attempts,
      );
    }
    if (!allowlist.has(c.guildId)) {
      return finish(
        c,
        from,
        {
          status: "FAILED",
          retryable: false,
          errorCode: "GUILD_NOT_ALLOWED",
          outcome: "failed",
        },
        c.attempts,
      );
    }
    if (!(await repository.claim(c.id, from, policy(), at))) return "skipped";
    return execute(c, c.attempts + 1);
  };

  /** Read-only: did an UNCERTAIN attempt reach the member? Never re-executes. */
  const verify = async (c: CaseRow): Promise<boolean> => {
    const guild = discord.guild(c.guildId);
    if (!guild || !allowlist.has(c.guildId)) return false;
    let applied: boolean | null = null;
    let outcome = "unverifiable";
    if (c.actionType === "TIMEOUT_REMOVE" || c.timeoutUntil) {
      let lookup: MemberLookup;
      try {
        lookup = await discord.fetchMember(c.guildId, c.targetDiscordId);
      } catch {
        return false;
      }
      if (lookup.ok) {
        applied = wasApplied(
          c.actionType,
          c.timeoutUntil,
          lookup.member.timeoutUntil,
          now(),
        );
        outcome = applied ? "applied" : "not_applied";
      } else if (lookup.retryable) {
        return false; // transient: look again on a later pass
      } else {
        outcome =
          lookup.errorCode === "MEMBER_NOT_FOUND"
            ? "member_not_found"
            : "unreadable";
      }
    }
    const recorded = await repository.recordVerification(
      c,
      applied === true,
      outcome,
      now(),
    );
    if (recorded) {
      logger.info("moderation_case_verified", {
        caseId: c.id,
        communityId: c.communityId,
        actionType: c.actionType,
        applied: applied === true,
        outcome,
      });
    }
    return recorded;
  };

  const run = async (): Promise<RunSummary> => {
    const startedAt = now().getTime();
    const summary: RunSummary = {
      processed: 0,
      succeeded: 0,
      failed: 0,
      uncertain: 0,
      verified: 0,
      errors: 0,
      durationMs: 0,
    };
    const guarded = async (c: CaseRow, work: () => Promise<void>) => {
      if (stopped) return;
      try {
        await work();
      } catch (error) {
        summary.errors += 1;
        // Name and code only: a database error message can echo row values.
        const { name, code } = describeError(error);
        logger.error("moderation_case_error", {
          caseId: c.id,
          communityId: c.communityId,
          errorName: name,
          errorCode: code ?? null,
        });
      }
    };

    // 1. Restart recovery: a RUNNING case whose process died may have written.
    for (const c of await repository.listStaleRunning(
      new Date(startedAt - STALE_RUNNING_MS),
      BATCH_SIZE,
    )) {
      await guarded(c, async () => {
        const outcome = await finish(
          c,
          "RUNNING",
          {
            status: "UNCERTAIN",
            retryable: false,
            errorCode: "INTERRUPTED",
            outcome: "interrupted",
            staleBefore: new Date(startedAt - STALE_RUNNING_MS),
          },
          c.attempts,
        );
        if (outcome === "uncertain") {
          summary.processed += 1;
          summary.uncertain += 1;
        }
      });
    }

    // 2. New work: PENDING (also after a restart), then due retries.
    for (const c of await repository.listCandidates(policy(), BATCH_SIZE)) {
      await guarded(c, async () => {
        const outcome = await processCandidate(c);
        if (outcome === "skipped") return;
        summary.processed += 1;
        summary[outcome] += 1;
      });
    }

    // 3. Unconfirmed attempts: read the member back, once.
    if (!stopped) {
      for (const c of await repository.listUnverified(
        [...allowlist.ids],
        BATCH_SIZE,
      )) {
        await guarded(c, async () => {
          if (await verify(c)) summary.verified += 1;
        });
      }
    }

    summary.durationMs = now().getTime() - startedAt;
    // The pass runs every few seconds: only log when something happened.
    if (summary.processed + summary.verified + summary.errors > 0) {
      logger.info("moderation_run_finished", { ...summary });
    }
    return summary;
  };

  const runOnce = (): Promise<RunSummary | null> => {
    if (stopped || inFlight) return Promise.resolve(null);
    const current = run()
      .catch((error: unknown) => {
        logger.error("moderation_run_failed", describeError(error));
        return null;
      })
      .finally(() => {
        if (inFlight === current) inFlight = null;
      });
    inFlight = current;
    return current;
  };

  return {
    runOnce,
    start() {
      if (timer || stopped) return;
      void runOnce();
      timer = setInterval(() => void runOnce(), intervalMs);
      timer.unref?.();
    },
    async stop(timeoutMs = STOP_TIMEOUT_MS) {
      stopped = true;
      if (timer) clearInterval(timer);
      timer = undefined;
      const pending = inFlight;
      if (!pending) return;
      let timeout: ReturnType<typeof setTimeout> | undefined;
      const expired = new Promise<void>((resolve) => {
        timeout = setTimeout(() => {
          logger.warn("moderation_stop_timeout", { timeoutMs });
          resolve();
        }, timeoutMs);
      });
      await Promise.race([pending.then(() => undefined), expired]);
      clearTimeout(timeout);
    },
  };
}
