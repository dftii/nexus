// @vitest-environment jsdom
import { render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  requireUser: vi.fn(),
  getModerationPage: vi.fn(),
  getCaseDetailPage: vi.fn(),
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
vi.mock("@/server/moderation", () => ({
  getModerationPage: mocks.getModerationPage,
  getCaseDetailPage: mocks.getCaseDetailPage,
  canViewModeration: (role: string) =>
    role === "OWNER" || role === "ADMIN" || role === "MODERATOR",
}));
vi.mock("@/features/moderation/actions", () => ({
  createCaseAction: vi.fn(),
  resolveCaseAction: vi.fn(),
  correctCaseAction: vi.fn(),
}));

import ModerationPage from "@/app/(app)/(protected)/moderation/page";
import CasePage from "@/app/(app)/(protected)/moderation/cases/[id]/page";
import Loading from "@/app/(app)/(protected)/moderation/loading";
import { DEFAULT_CASE_FILTERS } from "@/lib/moderation-params";

const NOW = new Date();
const user = { id: "user_1", name: "Ada", image: null };
const community = (role = "OWNER") => ({
  id: "com_1",
  discordGuildId: "111111111111111111",
  name: "Pixel Guild",
  iconUrl: null,
  role,
  botConnected: true,
});
const bot = (status: "not_installed" | "offline" | "online") => ({
  status,
  connectedAt: status === "not_installed" ? null : NOW,
  lastSeenAt: status === "online" ? NOW : null,
});

const caseView = (over: Record<string, unknown> = {}) => ({
  id: "case_1",
  actionType: "TIMEOUT",
  status: "SUCCEEDED",
  targetDiscordId: "123456789012345678",
  targetUsername: "ada",
  reason: "Spamming links",
  durationSeconds: 3600,
  moderatorName: "Mod One",
  moderatorDiscordId: "999999999999999999",
  attempts: 1,
  retryable: false,
  errorCode: null,
  safeError: null,
  timeoutUntil: null,
  verifiedAt: null,
  resolvedAt: null,
  createdAt: new Date("2026-12-04T10:00:00Z"),
  completedAt: null,
  ...over,
});

const overview = (over: Record<string, unknown> = {}) => ({
  canManage: true,
  stats: {
    totalCases: 0,
    warningsLast7Days: 0,
    activeTimeouts: [],
    inProgress: 0,
    needsAttention: 0,
  },
  filters: DEFAULT_CASE_FILTERS,
  total: 0,
  cases: [],
  hasNextPage: false,
  ...over,
});

function ok(
  status: "not_installed" | "offline" | "online",
  activity: unknown,
  role = "OWNER",
) {
  return {
    status: "ok",
    community: community(role),
    bot: bot(status),
    activity: status === "not_installed" ? null : activity,
  };
}

async function renderPage(search: Record<string, unknown> = {}) {
  render(await ModerationPage({ searchParams: Promise.resolve(search) }));
}

beforeEach(() => {
  vi.stubEnv("AUTH_SECRET", "test-secret-value");
  vi.stubEnv("AUTH_DISCORD_ID", "123456789012345678");
  vi.stubEnv("AUTH_DISCORD_SECRET", "test-client-secret-value");
  mocks.requireUser.mockReset().mockResolvedValue(user);
  mocks.getModerationPage.mockReset().mockResolvedValue(null);
  mocks.getCaseDetailPage.mockReset().mockResolvedValue(null);
  mocks.refresh.mockClear();
  mocks.redirect.mockClear();
});
afterEach(() => vi.unstubAllEnvs());

describe("/moderation: gate and params", () => {
  it("lets requireUser redirect a visitor and reads nothing else", async () => {
    mocks.requireUser.mockRejectedValue(new Error("NEXT_REDIRECT:/login"));
    await expect(renderPage()).rejects.toThrow("NEXT_REDIRECT:/login");
    expect(mocks.getModerationPage).not.toHaveBeenCalled();
  });

  it("redirects to /onboarding without a community", async () => {
    await expect(renderPage()).rejects.toThrow("NEXT_REDIRECT:/onboarding");
  });

  it("queries with the user id and validated filters, never a community id", async () => {
    mocks.getModerationPage.mockResolvedValue(ok("online", overview()));
    await renderPage({
      q: "ada",
      status: "FAILED",
      page: "3",
      communityId: "other",
      action: "BAN",
    });
    expect(mocks.getModerationPage).toHaveBeenCalledWith(
      "user_1",
      { ...DEFAULT_CASE_FILTERS, q: "ada", status: "FAILED", page: 3 },
      expect.any(Date),
    );
  });

  it("shows a retryable error when the database fails", async () => {
    mocks.getModerationPage.mockResolvedValue({
      status: "error",
      community: community(),
    });
    await renderPage({ status: "FAILED" });
    expect(screen.getByRole("alert")).toHaveTextContent(/couldn't load/);
    expect(screen.getByRole("link", { name: /Try again/ })).toHaveAttribute(
      "href",
      "/moderation?status=FAILED",
    );
  });

  it("shows permission denied to a plain member", async () => {
    mocks.getModerationPage.mockResolvedValue(ok("online", null, "MEMBER"));
    await renderPage();
    expect(
      screen.getByText(
        /Moderation is for owners, administrators and moderators/,
      ),
    ).toBeInTheDocument();
    expect(screen.queryByLabelText("Reason")).not.toBeInTheDocument();
  });

  it("shows the install panel when the bot is not installed", async () => {
    mocks.getModerationPage.mockResolvedValue(ok("not_installed", null));
    await renderPage();
    expect(
      screen.getByText("Add the NEXUS bot to Pixel Guild"),
    ).toBeInTheDocument();
  });
});

describe("/moderation: states", () => {
  it("shows the empty state, the overview zeros and the create form", async () => {
    mocks.getModerationPage.mockResolvedValue(ok("online", overview()));
    await renderPage();
    expect(screen.getByText("No cases yet")).toBeInTheDocument();
    expect(screen.getByText("Nothing needs attention.")).toBeInTheDocument();
    expect(
      screen.getByRole("region", { name: "New moderation action" }),
    ).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Audit trail" })).toHaveAttribute(
      "href",
      "/moderation/audit",
    );
  });

  it("warns when the bot is offline, in the panel and in the form", async () => {
    mocks.getModerationPage.mockResolvedValue(ok("offline", overview()));
    await renderPage();
    expect(
      screen.getByText("The bot is installed but not reporting"),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/You can still queue a request/),
    ).toBeInTheDocument();
  });

  it("populated: stats, active timeouts, cases with safe notes, links to detail", async () => {
    mocks.getModerationPage.mockResolvedValue(
      ok(
        "online",
        overview({
          total: 2,
          stats: {
            totalCases: 7,
            warningsLast7Days: 3,
            activeTimeouts: [
              {
                caseId: "case_1",
                targetDiscordId: "123456789012345678",
                targetUsername: "ada",
                until: new Date("2026-12-05T10:00:00Z"),
              },
            ],
            inProgress: 1,
            needsAttention: 2,
          },
          cases: [
            caseView(),
            caseView({
              id: "case_2",
              status: "FAILED",
              errorCode: "MISSING_PERMISSIONS",
              safeError: "The bot lacks the Moderate Members permission.",
            }),
          ],
        }),
      ),
    );
    await renderPage();
    const statsGrid = () => screen.getByRole("region", { name: "Overview" });
    const stat = (label: string) =>
      within(statsGrid()).getByText(label).closest("dl") as HTMLElement;
    expect(stat("Cases")).toHaveTextContent("7");
    expect(stat("Warnings, last 7 days")).toHaveTextContent("3");
    expect(stat("Active timeouts")).toHaveTextContent("1");
    expect(stat("In progress")).toHaveTextContent("1");
    expect(
      screen.getByText(/cases need attention/).closest("p"),
    ).toHaveTextContent("2 cases need attention");
    expect(screen.getByText("Members timed out now")).toBeInTheDocument();
    const links = screen.getAllByRole("link", {
      name: /Timeout \(1 hour\) · ada/,
    });
    expect(links[0]).toHaveAttribute("href", "/moderation/cases/case_1");
    expect(
      screen.getByText(/lacks the Moderate Members permission/),
    ).toBeInTheDocument();
  });

  it("MODERATOR sees cases read-only, without the create form", async () => {
    mocks.getModerationPage.mockResolvedValue(
      ok(
        "online",
        overview({ canManage: false, total: 1, cases: [caseView()] }),
        "MODERATOR",
      ),
    );
    await renderPage();
    expect(
      screen.getByText(/Only owners and administrators can create actions/),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("region", { name: "New moderation action" }),
    ).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Reason")).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Timeout/ })).toBeInTheDocument();
  });

  it("filters are a GET form with the current values", async () => {
    mocks.getModerationPage.mockResolvedValue(
      ok(
        "online",
        overview({
          filters: { ...DEFAULT_CASE_FILTERS, q: "ada", status: "FAILED" },
        }),
      ),
    );
    await renderPage({ q: "ada", status: "FAILED" });
    const form = screen.getByRole("form", { name: "Filter cases" });
    expect(form).toHaveAttribute("method", "get");
    expect(within(form).getByLabelText("Member")).toHaveValue("ada");
    expect(within(form).getByLabelText("Status")).toHaveValue("FAILED");
    expect(screen.getByRole("link", { name: "Clear filters" })).toHaveAttribute(
      "href",
      "/moderation",
    );
    expect(
      screen.getByText("No cases match these filters"),
    ).toBeInTheDocument();
  });

  it("paginates with shareable links that keep the filters", async () => {
    mocks.getModerationPage.mockResolvedValue(
      ok(
        "online",
        overview({
          filters: { ...DEFAULT_CASE_FILTERS, status: "FAILED", page: 2 },
          total: 60,
          hasNextPage: true,
          cases: [caseView()],
        }),
      ),
    );
    await renderPage({ status: "FAILED", page: "2" });
    const pager = screen.getByRole("navigation", { name: "Pagination" });
    expect(
      within(pager).getByRole("link", { name: "Previous page" }),
    ).toHaveAttribute("href", "/moderation?status=FAILED");
    expect(
      within(pager).getByRole("link", { name: "Next page" }),
    ).toHaveAttribute("href", "/moderation?status=FAILED&page=3");
  });
});

describe("/moderation/cases/[id]", () => {
  const detail = (over: Record<string, unknown> = {}) => ({
    canManage: true,
    case: caseView({
      status: "UNCERTAIN",
      errorCode: "UNCONFIRMED",
      safeError: "Discord did not confirm the action.",
    }),
    previous: [
      caseView({ id: "case_0", actionType: "WARN", durationSeconds: null }),
    ],
    events: [
      {
        id: "e1",
        action: "moderation.timeout.requested",
        actorType: "USER",
        actorName: "Mod One",
        note: null,
        choice: null,
        applied: null,
        outcome: null,
        createdAt: NOW,
      },
      {
        id: "e2",
        action: "moderation.case.corrected",
        actorType: "USER",
        actorName: "Mod One",
        note: "Wrong reason",
        choice: null,
        applied: null,
        outcome: null,
        createdAt: NOW,
      },
    ],
    ...over,
  });
  const renderDetail = async (id = "case_1") =>
    render(await CasePage({ params: Promise.resolve({ id }) }));

  it("looks the id up through the server module with the user id only", async () => {
    mocks.getCaseDetailPage.mockResolvedValue(ok("online", detail()));
    await renderDetail();
    expect(mocks.getCaseDetailPage).toHaveBeenCalledWith(
      "user_1",
      "case_1",
      expect.any(Date),
    );
  });

  it("shows fields, the safe error, history, events and the forms to an administrator", async () => {
    mocks.getCaseDetailPage.mockResolvedValue(ok("online", detail()));
    await renderDetail();
    expect(
      screen.getByText("Discord did not confirm the action."),
    ).toBeInTheDocument();
    expect(
      screen.getByText("Mod One (999999999999999999)"),
    ).toBeInTheDocument();
    expect(screen.getByText("Note: Wrong reason")).toBeInTheDocument();
    expect(
      screen.getByText("Warning · ada (123456789012345678)"),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "It was applied" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "It was not applied" }),
    ).toBeInTheDocument();
    expect(screen.getByLabelText("Add a correction note")).toBeInTheDocument();
  });

  it("hides the resolve and correction forms from a moderator", async () => {
    mocks.getCaseDetailPage.mockResolvedValue(
      ok("online", detail({ canManage: false }), "MODERATOR"),
    );
    await renderDetail();
    expect(
      screen.queryByRole("button", { name: "It was applied" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByLabelText("Add a correction note"),
    ).not.toBeInTheDocument();
    expect(
      screen.getByText(/An owner or administrator needs to check this/),
    ).toBeInTheDocument();
  });

  it("offers no resolution once it was resolved", async () => {
    mocks.getCaseDetailPage.mockResolvedValue(
      ok(
        "online",
        detail({
          case: caseView({
            status: "SUCCEEDED",
            resolvedAt: NOW,
            errorCode: "UNCONFIRMED",
            safeError: "Discord did not confirm the action.",
          }),
        }),
      ),
    );
    await renderDetail();
    expect(
      screen.queryByRole("button", { name: "It was applied" }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByText(/A moderator confirmed it was applied/),
    ).toBeInTheDocument();
  });

  it("says not found for a case outside the community", async () => {
    mocks.getCaseDetailPage.mockResolvedValue(
      ok("online", detail({ case: null, previous: [], events: [] })),
    );
    await renderDetail("case_B");
    expect(screen.getByText("Case not found")).toBeInTheDocument();
  });

  it("denies a plain member", async () => {
    mocks.getCaseDetailPage.mockResolvedValue(ok("online", null, "MEMBER"));
    await renderDetail();
    expect(screen.getByText(/Moderation is for owners/)).toBeInTheDocument();
  });
});

describe("/moderation: loading", () => {
  it("renders a busy status skeleton", () => {
    render(<Loading />);
    const status = screen.getByRole("status");
    expect(status).toHaveAttribute("aria-busy", "true");
    expect(status).toHaveTextContent("Loading moderation...");
  });
});
