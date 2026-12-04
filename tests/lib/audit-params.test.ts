import { describe, expect, it } from "vitest";
import { AUDIT_ACTIONS } from "@/lib/audit";
import {
  AUDIT_PAGE_SIZE,
  MAX_AUDIT_PAGE,
  auditHref,
  parseAuditParams,
} from "@/lib/audit-params";

const NONE = {
  action: null,
  actor: null,
  entityType: null,
  from: null,
  to: null,
  page: 1,
};

describe("parseAuditParams", () => {
  it("defaults to no filter on page 1", () => {
    expect(parseAuditParams({})).toEqual(NONE);
    expect(AUDIT_PAGE_SIZE).toBe(25);
  });

  it("accepts valid values", () => {
    expect(
      parseAuditParams({
        action: "automation.rule.created",
        actor: "BOT",
        entity: "moderation_case",
        from: "2026-12-01",
        to: "2026-12-04",
        page: "3",
      }),
    ).toEqual({
      action: "automation.rule.created",
      actor: "BOT",
      entityType: "moderation_case",
      from: "2026-12-01",
      to: "2026-12-04",
      page: 3,
    });
  });

  it("accepts every known action and nothing else", () => {
    for (const action of Object.keys(AUDIT_ACTIONS)) {
      expect(parseAuditParams({ action }).action).toBe(action);
    }
    expect(parseAuditParams({ action: "moderation.*" }).action).toBeNull();
    expect(parseAuditParams({ action: "' OR 1=1 --" }).action).toBeNull();
  });

  it.each([
    ["empty strings", { action: "", actor: "", entity: "", from: "", to: "" }],
    ["arrays", { action: ["a", "b"], page: ["2"], from: ["2026-12-01"] }],
    ["numbers", { page: 2, from: 20261201 }],
    ["junk", { actor: "bot", entity: "users", from: "yesterday", page: "x" }],
    ["impossible dates", { from: "2026-02-31", to: "2026-13-01" }],
  ])("falls back to no filter for %s", (_label, raw) => {
    expect(parseAuditParams(raw)).toEqual(NONE);
  });

  it.each(["0", "-1", "1.5", "01", "1000", String(MAX_AUDIT_PAGE + 1)])(
    "rejects page %s",
    (page) => {
      expect(parseAuditParams({ page }).page).toBe(1);
    },
  );

  it("allows the deepest page", () => {
    expect(parseAuditParams({ page: String(MAX_AUDIT_PAGE) }).page).toBe(
      MAX_AUDIT_PAGE,
    );
  });

  it("reads a reversed date range as the same days the other way round", () => {
    expect(
      parseAuditParams({ from: "2026-12-04", to: "2026-12-01" }),
    ).toMatchObject({ from: "2026-12-01", to: "2026-12-04" });
  });

  it("ignores a community id smuggled into the URL", () => {
    expect(parseAuditParams({ communityId: "x", community: "y" })).toEqual(
      NONE,
    );
  });
});

describe("auditHref", () => {
  it("is the bare path without filters or page", () => {
    expect(auditHref(NONE)).toBe("/moderation/audit");
  });

  it("keeps only set filters and the page past 1", () => {
    const filters = parseAuditParams({
      action: "xp.settings.updated",
      from: "2026-12-01",
      page: "2",
    });
    expect(auditHref(filters)).toBe(
      "/moderation/audit?action=xp.settings.updated&from=2026-12-01&page=2",
    );
    expect(auditHref(filters, 1)).toBe(
      "/moderation/audit?action=xp.settings.updated&from=2026-12-01",
    );
    expect(
      parseAuditParams(
        Object.fromEntries(
          new URL(auditHref(filters), "http://x").searchParams,
        ),
      ),
    ).toEqual(filters);
  });
});
