import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  findMany: vi.fn(),
  getActiveCommunity: vi.fn(),
}));
vi.mock("@/server/db", () => ({
  getDb: () => ({ auditEvent: { findMany: mocks.findMany } }),
}));
vi.mock("@/server/communities", () => ({
  getActiveCommunity: mocks.getActiveCommunity,
}));

import { parseAuditParams } from "@/lib/audit-params";
import { getAuditPage } from "@/server/audit/context";
import { loadAuditPage } from "@/server/audit/queries";

const row = (i: number, metadata: unknown = {}) => ({
  id: `e${i}`,
  createdAt: new Date(Date.UTC(2026, 11, 4, 12, 0, 0, i)),
  actorType: "USER",
  actorName: "Ana",
  actorDiscordId: "900000000000000001",
  action: "xp.settings.updated",
  entityType: "community",
  entityId: "com_1",
  metadata,
});
const NONE = parseAuditParams({});

beforeEach(() => {
  mocks.findMany.mockReset().mockResolvedValue([]);
  mocks.getActiveCommunity
    .mockReset()
    .mockResolvedValue({ id: "com_1", role: "OWNER" });
});

describe("loadAuditPage", () => {
  it("is always scoped to the community and ordered newest first with a tiebreaker", async () => {
    await loadAuditPage("com_1", NONE);
    const args = mocks.findMany.mock.calls[0]![0];
    expect(args.where).toEqual({ communityId: "com_1" });
    expect(args.orderBy).toEqual([{ createdAt: "desc" }, { id: "desc" }]);
    expect(args.skip).toBe(0);
    expect(args.take).toBe(26);
  });

  it("applies filters, UTC day bounds and the page offset", async () => {
    await loadAuditPage(
      "com_1",
      parseAuditParams({
        action: "automation.rule.deleted",
        actor: "USER",
        entity: "automation_rule",
        from: "2026-12-01",
        to: "2026-12-03",
        page: "3",
      }),
    );
    const args = mocks.findMany.mock.calls[0]![0];
    expect(args.where).toEqual({
      communityId: "com_1",
      action: "automation.rule.deleted",
      actorType: "USER",
      entityType: "automation_rule",
      createdAt: {
        gte: new Date("2026-12-01T00:00:00.000Z"),
        lt: new Date("2026-12-04T00:00:00.000Z"),
      },
    });
    expect(args.skip).toBe(50);
  });

  it("returns 25 rows and says there is a next page when 26 came back", async () => {
    mocks.findMany.mockResolvedValue(
      Array.from({ length: 26 }, (_, i) => row(i)),
    );
    const page = await loadAuditPage("com_1", NONE);
    expect(page.rows).toHaveLength(25);
    expect(page.hasNextPage).toBe(true);
    mocks.findMany.mockResolvedValue([row(1)]);
    expect((await loadAuditPage("com_1", NONE)).hasNextPage).toBe(false);
  });

  it("keeps only scalar metadata, as text", async () => {
    mocks.findMany.mockResolvedValue([
      row(1, {
        name: "<b>Busy</b>",
        threshold: 100,
        enabled: true,
        previous: null,
        nested: { a: 1 },
        list: [1],
      }),
      row(2, [1, 2]),
      row(3, null),
    ]);
    const { rows } = await loadAuditPage("com_1", NONE);
    expect(rows[0]!.metadata).toEqual([
      { key: "enabled", value: "true" },
      { key: "name", value: "<b>Busy</b>" },
      { key: "previous", value: "none" },
      { key: "threshold", value: "100" },
    ]);
    expect(rows[1]!.metadata).toEqual([]);
    expect(rows[2]!.metadata).toEqual([]);
  });
});

describe("getAuditPage", () => {
  it("is null without a community", async () => {
    mocks.getActiveCommunity.mockResolvedValue(null);
    expect(await getAuditPage("u1", NONE)).toBeNull();
    expect(mocks.findMany).not.toHaveBeenCalled();
  });

  it.each(["OWNER", "ADMIN", "MODERATOR"])(
    "%s sees events of their community",
    async (role) => {
      mocks.getActiveCommunity.mockResolvedValue({ id: "com_9", role });
      const out = await getAuditPage("u1", NONE);
      expect(out).toMatchObject({ status: "ok", rows: [], hasNextPage: false });
      expect(mocks.findMany.mock.calls[0]![0].where.communityId).toBe("com_9");
    },
  );

  it("denies a MEMBER without querying", async () => {
    mocks.getActiveCommunity.mockResolvedValue({ id: "com_1", role: "MEMBER" });
    expect(await getAuditPage("u1", NONE)).toMatchObject({ status: "denied" });
    expect(mocks.findMany).not.toHaveBeenCalled();
  });

  it("turns a database failure into an error without details", async () => {
    mocks.findMany.mockRejectedValue(new Error("postgres://u:p@host"));
    const out = await getAuditPage("u1", NONE);
    expect(out).toMatchObject({ status: "error" });
    expect(JSON.stringify(out)).not.toContain("postgres");
  });
});
