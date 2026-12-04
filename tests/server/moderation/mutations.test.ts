/* eslint-disable @typescript-eslint/no-explicit-any -- loose mocks of the Prisma client */
import { beforeEach, describe, expect, it, vi } from "vitest";

const holder = vi.hoisted(() => ({
  community: undefined as unknown,
  tx: undefined as Record<string, any> | undefined,
  db: undefined as Record<string, any> | undefined,
}));
vi.mock("@/server/db", () => ({ getDb: () => holder.db }));
vi.mock("@/server/communities", () => ({
  getActiveCommunity: async () => holder.community,
}));

import {
  addCorrection,
  createCase,
  resolveCase,
} from "@/server/moderation/mutations";

const REQ = "4f0d2f6c-8a2b-4c1d-9e3f-0a1b2c3d4e5f";
const request = (over: Record<string, unknown> = {}) => ({
  requestId: REQ,
  actionType: "WARN",
  targetDiscordId: "123456789012345678",
  reason: "Spamming links",
  ...over,
});

function setRole(role: string) {
  holder.community = {
    id: "com_A",
    discordGuildId: "111111111111111111",
    name: "A",
    iconUrl: null,
    role,
    botConnected: true,
  };
}

let tx: any;
function makeTx(): any {
  return {
    user: {
      findUniqueOrThrow: vi.fn(async () => ({
        discordId: "999999999999999999",
        username: "mod",
        displayName: "Mod",
      })),
    },
    moderationCase: {
      create: vi.fn(async () => ({ id: "case_1" })),
      updateMany: vi.fn(async () => ({ count: 1 })),
    },
    auditEvent: { create: vi.fn(async () => ({})) },
  };
}

beforeEach(() => {
  tx = makeTx();
  holder.db = {
    ...tx,
    moderationCase: {
      ...tx.moderationCase,
      findFirst: vi.fn(async () => null),
    },
    $transaction: vi.fn(async (cb: (t: unknown) => unknown) => cb(tx)),
  };
  setRole("OWNER");
});

const db = () => holder.db as any;

describe("createCase", () => {
  it("writes the case and its audit event in one transaction, from the session community", async () => {
    const result = await createCase(
      "user_1",
      request({ communityId: "com_B" }),
    );
    expect(result).toEqual({ status: "ok", caseId: "case_1" });
    expect(db().$transaction).toHaveBeenCalledTimes(1);
    const data = tx.moderationCase.create.mock.calls[0]![0].data;
    expect(data).toMatchObject({
      communityId: "com_A",
      requestId: REQ,
      actionType: "WARN",
      durationSeconds: null,
      moderatorId: "user_1",
      moderatorDiscordId: "999999999999999999",
      moderatorName: "Mod",
    });
    const audit = tx.auditEvent.create.mock.calls[0]![0].data;
    expect(audit).toMatchObject({
      communityId: "com_A",
      action: "moderation.warn.requested",
      entityType: "moderation_case",
      entityId: "case_1",
      correlationId: "case_1",
      actorType: "USER",
    });
    expect(audit.metadata).toMatchObject({ reason: "Spamming links" });
  });

  it("stores the duration only for timeouts and names the audit action", async () => {
    await createCase(
      "user_1",
      request({ actionType: "TIMEOUT", durationSeconds: "3600" }),
    );
    expect(
      tx.moderationCase.create.mock.calls[0]![0].data.durationSeconds,
    ).toBe(3600);
    expect(tx.auditEvent.create.mock.calls[0]![0].data.action).toBe(
      "moderation.timeout.requested",
    );
  });

  it.each(["MODERATOR", "MEMBER"])(
    "rejects %s without writing anything",
    async (role) => {
      setRole(role);
      expect(await createCase("user_1", request())).toEqual({
        status: "error",
        code: "forbidden",
      });
      expect(db().$transaction).not.toHaveBeenCalled();
    },
  );

  it("returns no_community without a community", async () => {
    holder.community = null;
    expect(await createCase("user_1", request())).toMatchObject({
      code: "no_community",
    });
  });

  it("rejects invalid input with field errors and writes nothing", async () => {
    const result = await createCase(
      "user_1",
      request({ reason: " ", targetDiscordId: "abc" }),
    );
    expect(result).toMatchObject({ status: "error", code: "invalid" });
    expect(Object.keys((result as any).fieldErrors).sort()).toEqual([
      "reason",
      "targetDiscordId",
    ]);
    expect(db().$transaction).not.toHaveBeenCalled();
  });

  it("returns the existing case when the same request is submitted twice", async () => {
    db().$transaction.mockRejectedValueOnce(
      Object.assign(new Error("unique"), { code: "P2002" }),
    );
    db().moderationCase.findFirst.mockResolvedValueOnce({ id: "case_first" });
    expect(await createCase("user_1", request())).toEqual({
      status: "ok",
      caseId: "case_first",
    });
    expect(db().moderationCase.findFirst).toHaveBeenCalledWith({
      where: { communityId: "com_A", requestId: REQ },
      select: { id: true },
    });
  });

  it("reports a request already in progress for the member", async () => {
    db().$transaction.mockRejectedValueOnce(
      Object.assign(new Error("unique"), { code: "P2002" }),
    );
    expect(
      await createCase("user_1", request({ actionType: "TIMEOUT_REMOVE" })),
    ).toEqual({ status: "error", code: "in_progress" });
  });

  it("hides database failures", async () => {
    db().$transaction.mockRejectedValueOnce(
      new Error("connection refused: postgres://secret@host/db"),
    );
    expect(await createCase("user_1", request())).toEqual({
      status: "error",
      code: "db_error",
    });
  });
});

describe("resolveCase", () => {
  beforeEach(() => {
    db().moderationCase.findFirst.mockResolvedValue({
      status: "UNCERTAIN",
      resolvedAt: null,
      actionType: "TIMEOUT",
    });
  });

  it.each([
    ["applied", "SUCCEEDED"],
    ["not_applied", "FAILED"],
  ] as const)(
    "%s -> %s, conditionally, with an audit event",
    async (choice, status) => {
      expect(await resolveCase("user_1", "case_1", choice)).toEqual({
        status: "ok",
      });
      const call = tx.moderationCase.updateMany.mock.calls[0]![0];
      expect(call.where).toEqual({
        id: "case_1",
        communityId: "com_A",
        status: "UNCERTAIN",
        resolvedAt: null,
      });
      expect(call.data).toMatchObject({
        status,
        retryable: false,
        resolvedById: "user_1",
      });
      expect(tx.auditEvent.create.mock.calls[0]![0].data).toMatchObject({
        action: "moderation.case.resolved",
        entityId: "case_1",
        metadata: { choice, actionType: "TIMEOUT" },
      });
    },
  );

  it("is not found for another community's case", async () => {
    db().moderationCase.findFirst.mockResolvedValue(null);
    expect(await resolveCase("user_1", "case_B", "applied")).toMatchObject({
      code: "not_found",
    });
    expect(db().moderationCase.findFirst.mock.calls[0]![0].where).toEqual({
      id: "case_B",
      communityId: "com_A",
    });
  });

  it("refuses cases that are not unresolved UNCERTAIN", async () => {
    db().moderationCase.findFirst.mockResolvedValue({
      status: "SUCCEEDED",
      resolvedAt: null,
      actionType: "WARN",
    });
    expect(await resolveCase("user_1", "case_1", "applied")).toMatchObject({
      code: "already_resolved",
    });
    expect(db().$transaction).not.toHaveBeenCalled();
  });

  it("loses a race gracefully and writes no audit event", async () => {
    tx.moderationCase.updateMany.mockResolvedValueOnce({ count: 0 });
    expect(await resolveCase("user_1", "case_1", "applied")).toMatchObject({
      code: "already_resolved",
    });
    expect(tx.auditEvent.create).not.toHaveBeenCalled();
  });

  it("rejects a moderator", async () => {
    setRole("MODERATOR");
    expect(await resolveCase("user_1", "case_1", "applied")).toMatchObject({
      code: "forbidden",
    });
  });
});

describe("addCorrection", () => {
  beforeEach(() => {
    db().moderationCase.findFirst.mockResolvedValue({ actionType: "WARN" });
  });

  it("appends a sanitized audit event and never updates the case", async () => {
    expect(
      await addCorrection("user_1", "case_1", "  Wrong\nmember,\tsee ticket  "),
    ).toEqual({ status: "ok" });
    expect(tx.auditEvent.create.mock.calls[0]![0].data).toMatchObject({
      action: "moderation.case.corrected",
      entityId: "case_1",
      metadata: { note: "Wrong member, see ticket", actionType: "WARN" },
    });
    expect(tx.moderationCase.updateMany).not.toHaveBeenCalled();
  });

  it("requires a note and a case of this community", async () => {
    expect(await addCorrection("user_1", "case_1", "  ")).toMatchObject({
      code: "invalid",
      fieldErrors: { note: expect.any(String) },
    });
    db().moderationCase.findFirst.mockResolvedValue(null);
    expect(await addCorrection("user_1", "case_B", "valid note")).toMatchObject(
      {
        code: "not_found",
      },
    );
  });

  it("rejects a moderator", async () => {
    setRole("MODERATOR");
    expect(await addCorrection("user_1", "case_1", "valid note")).toMatchObject(
      {
        code: "forbidden",
      },
    );
    expect(db().$transaction).not.toHaveBeenCalled();
  });
});
