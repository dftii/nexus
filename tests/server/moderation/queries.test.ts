/* eslint-disable @typescript-eslint/no-explicit-any -- loose mocks of the Prisma client */
import { beforeEach, describe, expect, it, vi } from "vitest";

const holder = vi.hoisted(() => ({
  db: undefined as Record<string, any> | undefined,
}));
vi.mock("@/server/db", () => ({ getDb: () => holder.db }));

import { DEFAULT_CASE_FILTERS } from "@/lib/moderation-params";
import { loadCaseDetail, loadOverview } from "@/server/moderation/queries";

const NOW = new Date("2026-12-04T12:00:00.000Z");
const caseRow = (over: Record<string, unknown> = {}) => ({
  id: "c1",
  actionType: "TIMEOUT",
  status: "FAILED",
  targetDiscordId: "123456789012345678",
  targetUsername: "ada",
  reason: "spam",
  durationSeconds: 60,
  moderatorName: "Mod",
  moderatorDiscordId: "9",
  attempts: 1,
  retryable: false,
  errorCode: "MISSING_PERMISSIONS",
  timeoutUntil: null,
  verifiedAt: null,
  resolvedAt: null,
  createdAt: NOW,
  completedAt: NOW,
  ...over,
});

beforeEach(() => {
  holder.db = {
    moderationCase: {
      count: vi.fn(async () => 0),
      findMany: vi.fn(async () => []),
      findFirst: vi.fn(async () => null),
    },
    auditEvent: { findMany: vi.fn(async () => []) },
  };
});
const db = () => holder.db as any;

describe("loadOverview", () => {
  it("scopes every query to the community and orders newest first with a tie-break", async () => {
    await loadOverview(
      "com_A",
      { ...DEFAULT_CASE_FILTERS, page: 2 },
      true,
      NOW,
    );
    for (const [arg] of db().moderationCase.count.mock.calls) {
      expect(arg.where.communityId).toBe("com_A");
    }
    for (const [arg] of db().moderationCase.findMany.mock.calls) {
      expect(arg.where.communityId).toBe("com_A");
    }
    const list = db().moderationCase.findMany.mock.calls.find(
      ([arg]: any) => arg.orderBy && arg.skip !== undefined,
    )![0];
    expect(list).toMatchObject({
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      skip: 25,
      take: 26,
    });
  });

  it("builds the search, action, status and UTC-day filters", async () => {
    await loadOverview(
      "com_A",
      {
        q: "Ada",
        action: "TIMEOUT",
        status: "FAILED",
        from: "2026-11-01",
        to: "2026-11-30",
        page: 1,
      },
      false,
      NOW,
    );
    const list = db().moderationCase.findMany.mock.calls.find(
      ([arg]: any) => arg.skip !== undefined,
    )![0];
    expect(list.where).toEqual({
      communityId: "com_A",
      actionType: "TIMEOUT",
      status: "FAILED",
      OR: [
        { targetDiscordId: { contains: "Ada" } },
        { targetUsername: { contains: "Ada", mode: "insensitive" } },
      ],
      createdAt: {
        gte: new Date("2026-11-01T00:00:00.000Z"),
        lt: new Date("2026-12-01T00:00:00.000Z"),
      },
    });
  });

  it("maps the stored error code to a safe message and flags the next page", async () => {
    db().moderationCase.findMany.mockImplementation(async (arg: any) =>
      arg.skip !== undefined
        ? [
            caseRow(),
            caseRow({ id: "c2", errorCode: "SOMETHING_NEW" }),
            ...Array.from({ length: 24 }, (_, i) =>
              caseRow({ id: `x${i}`, errorCode: null }),
            ),
            caseRow({ id: "extra" }),
          ]
        : [],
    );
    const result = await loadOverview("com_A", DEFAULT_CASE_FILTERS, true, NOW);
    expect(result.cases).toHaveLength(25);
    expect(result.hasNextPage).toBe(true);
    expect(result.cases[0]!.safeError).toMatch(/Moderate Members/);
    expect(result.cases[1]!.safeError).toBe("The action did not complete.");
    expect(result.cases[2]!.safeError).toBeNull();
  });
});

describe("loadCaseDetail", () => {
  it("returns no case for an id outside the community", async () => {
    const detail = await loadCaseDetail("com_A", "case_B", true);
    expect(detail.case).toBeNull();
    expect(db().moderationCase.findFirst.mock.calls[0]![0].where).toEqual({
      id: "case_B",
      communityId: "com_A",
    });
    expect(db().auditEvent.findMany).not.toHaveBeenCalled();
  });

  it("reads the member's other cases and this case's events inside the community", async () => {
    db().moderationCase.findFirst.mockResolvedValue(caseRow());
    db().auditEvent.findMany.mockResolvedValue([
      {
        id: "e1",
        action: "moderation.case.corrected",
        actorType: "USER",
        actorName: "Mod",
        metadata: { note: "typo", extra: { nested: 1 } },
        createdAt: NOW,
      },
    ]);
    const detail = await loadCaseDetail("com_A", "c1", true);
    expect(db().moderationCase.findMany.mock.calls[0]![0].where).toEqual({
      communityId: "com_A",
      targetDiscordId: "123456789012345678",
      id: { not: "c1" },
    });
    expect(db().auditEvent.findMany.mock.calls[0]![0].where).toEqual({
      communityId: "com_A",
      entityType: "moderation_case",
      entityId: "c1",
    });
    expect(detail.events[0]).toMatchObject({
      note: "typo",
      choice: null,
      applied: null,
    });
  });
});
