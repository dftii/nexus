// @vitest-environment jsdom
import { render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  requireUser: vi.fn(),
  getAuditPage: vi.fn(),
  refresh: vi.fn(),
  redirect: vi.fn((path: string) => {
    throw new Error(`NEXT_REDIRECT:${path}`);
  }),
}));

vi.mock("next/navigation", () => ({
  redirect: mocks.redirect,
  useRouter: () => ({ refresh: mocks.refresh }),
}));
vi.mock("@/server/auth", () => ({ requireUser: mocks.requireUser }));
vi.mock("@/server/audit/context", () => ({ getAuditPage: mocks.getAuditPage }));

import Loading from "@/app/(app)/(protected)/moderation/audit/loading";
import AuditPage from "@/app/(app)/(protected)/moderation/audit/page";

const community = (role = "OWNER") => ({
  id: "com_1",
  discordGuildId: "111111111111111111",
  name: "Pixel Guild",
  iconUrl: null,
  role,
  botConnected: true,
});
const event = (over: Record<string, unknown> = {}) => ({
  id: "e1",
  createdAt: new Date("2026-12-04T21:05:09.000Z"),
  actorType: "USER",
  actorName: "Ana",
  actorDiscordId: "900000000000000001",
  action: "automation.rule.created",
  entityType: "automation_rule",
  entityId: "rule_1",
  metadata: [{ key: "name", value: "Busy day" }],
  ...over,
});
const ok = (rows: unknown[], hasNextPage = false) => ({
  status: "ok",
  community: community(),
  rows,
  hasNextPage,
});

async function renderPage(search: Record<string, unknown> = {}) {
  render(await AuditPage({ searchParams: Promise.resolve(search) }));
}

beforeEach(() => {
  mocks.requireUser.mockReset().mockResolvedValue({ id: "user_1" });
  mocks.getAuditPage.mockReset().mockResolvedValue(ok([]));
  mocks.redirect.mockClear();
});

describe("/moderation/audit: gate", () => {
  it("lets requireUser redirect a visitor and reads nothing", async () => {
    mocks.requireUser.mockRejectedValue(new Error("NEXT_REDIRECT:/login"));
    await expect(renderPage()).rejects.toThrow("NEXT_REDIRECT:/login");
    expect(mocks.getAuditPage).not.toHaveBeenCalled();
  });

  it("redirects to /onboarding without a community", async () => {
    mocks.getAuditPage.mockResolvedValue(null);
    await expect(renderPage()).rejects.toThrow("NEXT_REDIRECT:/onboarding");
  });

  it("queries with the user id and validated filters, never a community id", async () => {
    await renderPage({
      action: "xp.settings.updated",
      page: "2",
      actor: "nope",
      communityId: "other",
    });
    expect(mocks.getAuditPage).toHaveBeenCalledWith("user_1", {
      action: "xp.settings.updated",
      actor: null,
      entityType: null,
      from: null,
      to: null,
      page: 2,
    });
  });
});

describe("/moderation/audit: states", () => {
  it("shows the denied state for a member", async () => {
    mocks.getAuditPage.mockResolvedValue({
      status: "denied",
      community: community("MEMBER"),
    });
    await renderPage();
    expect(
      screen.getByText(
        /audit trail is for owners, administrators and moderators/,
      ),
    ).toBeInTheDocument();
    expect(screen.queryByRole("table")).not.toBeInTheDocument();
  });

  it("shows an error state with a retry link that keeps the filters", async () => {
    mocks.getAuditPage.mockResolvedValue({
      status: "error",
      community: community(),
    });
    await renderPage({ actor: "BOT" });
    expect(screen.getByRole("alert")).toHaveTextContent(/couldn't load/);
    expect(screen.getByRole("link", { name: /Try again/ })).toHaveAttribute(
      "href",
      "/moderation/audit?actor=BOT",
    );
  });

  it("shows an empty state, and another one when filters hide everything", async () => {
    await renderPage();
    expect(
      screen.getByText("Nothing has been recorded yet"),
    ).toBeInTheDocument();
  });

  it("explains an empty filtered result", async () => {
    await renderPage({ actor: "BOT" });
    expect(
      screen.getByText("No events match these filters"),
    ).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Clear filters" })).toHaveAttribute(
      "href",
      "/moderation/audit",
    );
  });

  it("has a loading skeleton", () => {
    render(<Loading />);
    expect(screen.getByRole("status")).toHaveAttribute("aria-busy", "true");
  });
});

describe("/moderation/audit: content", () => {
  it("explains that this is not Discord's Audit Log and links back to /moderation", async () => {
    await renderPage();
    const note = screen.getByRole("region", { name: "What this record is" });
    expect(note).toHaveTextContent(/not Discord's server Audit Log/);
    expect(note).toHaveTextContent(/directly in Discord are not included/);
    expect(
      screen.getByRole("link", { name: /Back to Moderation/ }),
    ).toHaveAttribute("href", "/moderation");
  });

  it("renders time, actor, action label, entity and metadata", async () => {
    mocks.getAuditPage.mockResolvedValue(ok([event()]));
    await renderPage();
    const table = screen.getByRole("table");
    const cells = within(table).getAllByRole("cell");
    expect(cells[0]).toHaveTextContent("2026-12-04 21:05:09 UTC");
    expect(cells[1]).toHaveTextContent("Ana");
    expect(cells[1]).toHaveTextContent("900000000000000001");
    expect(cells[2]).toHaveTextContent("Automation rule created");
    expect(cells[3]).toHaveTextContent("Automation rule");
    expect(cells[3]).toHaveTextContent("rule_1");
    expect(cells[4]).toHaveTextContent("name:Busy day");
  });

  it("names the bot and links moderation cases to their page", async () => {
    mocks.getAuditPage.mockResolvedValue(
      ok([
        event({
          actorType: "BOT",
          actorName: null,
          actorDiscordId: null,
          action: "moderation.case.succeeded",
          entityType: "moderation_case",
          entityId: "case_1",
          metadata: [],
        }),
      ]),
    );
    await renderPage();
    const table = screen.getByRole("table");
    expect(within(table).getByText("NEXUS bot")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "case_1" })).toHaveAttribute(
      "href",
      "/moderation/cases/case_1",
    );
    expect(screen.getByText("None")).toBeInTheDocument();
  });

  it("renders metadata as text, never as HTML", async () => {
    mocks.getAuditPage.mockResolvedValue(
      ok([
        event({
          metadata: [{ key: "name", value: "<img src=x onerror=alert(1)>" }],
        }),
      ]),
    );
    await renderPage();
    expect(document.querySelector("img")).toBeNull();
    expect(
      screen.getByText("<img src=x onerror=alert(1)>"),
    ).toBeInTheDocument();
  });

  it("paginates with filter-preserving links", async () => {
    mocks.getAuditPage.mockResolvedValue(ok([event()], true));
    await renderPage({ actor: "USER", page: "2" });
    const nav = screen.getByRole("navigation", { name: "Pagination" });
    expect(
      within(nav).getByRole("link", { name: "Previous page" }),
    ).toHaveAttribute("href", "/moderation/audit?actor=USER");
    expect(
      within(nav).getByRole("link", { name: "Next page" }),
    ).toHaveAttribute("href", "/moderation/audit?actor=USER&page=3");
  });

  it("shows the filters with the active values", async () => {
    await renderPage({ action: "xp.settings.updated", from: "2026-12-01" });
    expect(screen.getByLabelText("Action")).toHaveValue("xp.settings.updated");
    expect(screen.getByLabelText("From (UTC day)")).toHaveValue("2026-12-01");
  });
});
