import { describe, expect, it } from "vitest";
import {
  DEFAULT_CASE_FILTERS,
  MAX_MODERATION_PAGE,
  hasCaseFilters,
  moderationHref,
  parseCaseFilters,
} from "@/lib/moderation-params";

describe("parseCaseFilters", () => {
  it("returns the defaults for no params", () => {
    expect(parseCaseFilters({})).toEqual(DEFAULT_CASE_FILTERS);
  });

  it("accepts valid values", () => {
    expect(
      parseCaseFilters({
        q: "  Ada  ",
        action: "TIMEOUT",
        status: "UNCERTAIN",
        from: "2026-11-01",
        to: "2026-11-30",
        page: "3",
      }),
    ).toEqual({
      q: "Ada",
      action: "TIMEOUT",
      status: "UNCERTAIN",
      from: "2026-11-01",
      to: "2026-11-30",
      page: 3,
    });
  });

  it.each([
    { action: "BAN" },
    { action: ["WARN", "TIMEOUT"] },
    { status: "done" },
    { from: "2026-13-01" },
    { from: "2026-02-30" },
    { to: "yesterday" },
    { page: "0" },
    { page: "-1" },
    { page: "1.5" },
    { page: String(MAX_MODERATION_PAGE + 1) },
    { page: ["2", "3"] },
    { q: "x".repeat(101) },
    { q: ["a", "b"] },
    { q: "   " },
  ])("falls back to the default for invalid params %j", (raw) => {
    expect(parseCaseFilters(raw)).toEqual(DEFAULT_CASE_FILTERS);
  });

  it("strips control characters from the search text", () => {
    expect(parseCaseFilters({ q: "a\u0000b\nc" }).q).toBe("a b c");
  });

  it("allows the deepest page", () => {
    expect(parseCaseFilters({ page: String(MAX_MODERATION_PAGE) }).page).toBe(
      MAX_MODERATION_PAGE,
    );
  });
});

describe("moderationHref", () => {
  it("leaves defaults out", () => {
    expect(moderationHref(DEFAULT_CASE_FILTERS)).toBe("/moderation");
  });

  it("round-trips filters through the URL", () => {
    const filters = parseCaseFilters({
      q: "ada lovelace",
      status: "FAILED",
      from: "2026-11-01",
      page: "2",
    });
    const params = Object.fromEntries(
      new URL(moderationHref(filters), "http://x").searchParams,
    );
    expect(parseCaseFilters(params)).toEqual(filters);
  });

  it("applies overrides", () => {
    expect(
      moderationHref({ ...DEFAULT_CASE_FILTERS, page: 4 }, { page: 5 }),
    ).toBe("/moderation?page=5");
  });
});

describe("hasCaseFilters", () => {
  it("ignores the page", () => {
    expect(hasCaseFilters({ ...DEFAULT_CASE_FILTERS, page: 3 })).toBe(false);
    expect(hasCaseFilters({ ...DEFAULT_CASE_FILTERS, status: "FAILED" })).toBe(
      true,
    );
  });
});
