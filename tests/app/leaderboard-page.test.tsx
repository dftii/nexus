// @vitest-environment jsdom
import { render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  requireUser: vi.fn(),
  getLeaderboardPage: vi.fn(),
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
vi.mock("@/server/engagement", () => ({
  getLeaderboardPage: mocks.getLeaderboardPage,
}));
vi.mock("@/features/leaderboard/actions", () => ({
  saveSettingsAction: vi.fn(),
}));

import LeaderboardPage from "@/app/(app)/(protected)/leaderboard/page";
import Loading from "@/app/(app)/(protected)/leaderboard/loading";
import { DEFAULT_ENGAGEMENT_SETTINGS, levelForXp } from "@/lib/engagement";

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

const row = (
  rank: number,
  name: string,
  totalXp: number,
  periodXp: number | null = null,
) => ({
  rank,
  discordId: `d${rank}`,
  username: name,
  totalXp,
  periodXp,
});

const overview = (over: Record<string, unknown> = {}) => ({
  settings: { ...DEFAULT_ENGAGEMENT_SETTINGS, enabled: true },
  enabledAt: new Date("2026-11-01T10:00:00Z"),
  period: "lifetime",
  page: 1,
  rows: [],
  hasNextPage: false,
  canManage: true,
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
  render(await LeaderboardPage({ searchParams: Promise.resolve(search) }));
}

beforeEach(() => {
  vi.stubEnv("AUTH_SECRET", "test-secret-value");
  vi.stubEnv("AUTH_DISCORD_ID", "123456789012345678");
  vi.stubEnv("AUTH_DISCORD_SECRET", "test-client-secret-value");
  mocks.requireUser.mockReset().mockResolvedValue(user);
  mocks.getLeaderboardPage.mockReset().mockResolvedValue(null);
  mocks.redirect.mockClear();
});
afterEach(() => vi.unstubAllEnvs());

describe("/leaderboard: gate and params", () => {
  it("lets requireUser redirect a visitor and reads nothing else", async () => {
    mocks.requireUser.mockRejectedValue(new Error("NEXT_REDIRECT:/login"));
    await expect(renderPage()).rejects.toThrow("NEXT_REDIRECT:/login");
    expect(mocks.getLeaderboardPage).not.toHaveBeenCalled();
  });

  it("redirects to /onboarding without a community", async () => {
    await expect(renderPage()).rejects.toThrow("NEXT_REDIRECT:/onboarding");
  });

  it("queries with the user id and validated period/page, never a community id", async () => {
    mocks.getLeaderboardPage.mockResolvedValue(ok("online", overview()));
    await renderPage({ period: "7d", page: "3", communityId: "other" });
    expect(mocks.getLeaderboardPage).toHaveBeenCalledWith(
      "user_1",
      "7d",
      3,
      expect.any(Date),
    );
  });

  it.each([
    { period: "year", page: "0" },
    { period: ["7d", "30d"], page: "-2" },
    { period: "7d", page: "9999" },
    { page: "1.5" },
  ])("falls back to lifetime page 1 for invalid params %j", async (search) => {
    mocks.getLeaderboardPage.mockResolvedValue(ok("online", overview()));
    await renderPage(search);
    const [, period, page] = mocks.getLeaderboardPage.mock.calls[0]!;
    expect(page).toBe(1);
    expect(period).toBe(search.period === "7d" ? "7d" : "lifetime");
  });

  it("shows a retryable error when the database fails", async () => {
    mocks.getLeaderboardPage.mockResolvedValue({
      status: "error",
      community: community(),
    });
    await renderPage({ period: "30d" });
    expect(screen.getByRole("alert")).toHaveTextContent(/couldn't load/);
    expect(screen.getByRole("link", { name: /Try again/ })).toHaveAttribute(
      "href",
      "/leaderboard?period=30d&page=1",
    );
  });

  it("shows the install panel when the bot is not installed", async () => {
    mocks.getLeaderboardPage.mockResolvedValue(ok("not_installed", null));
    await renderPage();
    expect(
      screen.getByText("Add the NEXUS bot to Pixel Guild"),
    ).toBeInTheDocument();
    expect(screen.queryByText("Leaderboard")).not.toBeInTheDocument();
  });
});

describe("/leaderboard: states", () => {
  it("explains that XP is off, with how to enable it for an administrator", async () => {
    mocks.getLeaderboardPage.mockResolvedValue(
      ok(
        "online",
        overview({ settings: DEFAULT_ENGAGEMENT_SETTINGS, enabledAt: null }),
      ),
    );
    await renderPage();
    expect(screen.getByRole("status")).toHaveTextContent(/XP is turned off/);
    expect(screen.getByRole("status")).toHaveTextContent(/XP settings below/);
    expect(
      screen.queryByText("Nobody has earned XP yet"),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole("region", { name: "XP settings" }),
    ).toBeInTheDocument();
  });

  it("tells a plain member to ask an administrator, and shows no settings form", async () => {
    mocks.getLeaderboardPage.mockResolvedValue(
      ok(
        "online",
        overview({
          settings: DEFAULT_ENGAGEMENT_SETTINGS,
          canManage: false,
        }),
        "MEMBER",
      ),
    );
    await renderPage();
    expect(screen.getByRole("status")).toHaveTextContent(
      /Ask an owner or administrator/,
    );
    expect(
      screen.queryByRole("region", { name: "XP settings" }),
    ).not.toBeInTheDocument();
    expect(screen.queryByLabelText("XP per message")).not.toBeInTheDocument();
  });

  it("warns when the bot is offline", async () => {
    mocks.getLeaderboardPage.mockResolvedValue(ok("offline", overview()));
    await renderPage();
    expect(
      screen.getByText("The bot is installed but not reporting"),
    ).toBeInTheDocument();
  });

  it("shows the empty state when XP is on and nobody has XP", async () => {
    mocks.getLeaderboardPage.mockResolvedValue(ok("online", overview()));
    await renderPage();
    expect(screen.getByText("Nobody has earned XP yet")).toBeInTheDocument();
    expect(screen.queryByRole("table")).not.toBeInTheDocument();
  });

  it("explains the rules: recorded messages only, no retroactive XP, no role rewards", async () => {
    mocks.getLeaderboardPage.mockResolvedValue(ok("online", overview()));
    await renderPage();
    const how = screen.getByRole("region", { name: "How XP works" });
    expect(how).toHaveTextContent(/Each recorded message earns 10 XP/);
    expect(how).toHaveTextContent(/every 60 seconds/);
    expect(how).toHaveTextContent(/500 XP per UTC day/);
    expect(how).toHaveTextContent(/Nothing is awarded retroactively/);
    expect(how).toHaveTextContent(
      /Role rewards for levels are not available yet/,
    );
  });
});

describe("/leaderboard: populated", () => {
  const rows = [row(1, "ada", 450), row(2, "grace", 90), row(3, "linus", 0)];

  it("renders a table with rank, member, level, XP and accessible progress", async () => {
    mocks.getLeaderboardPage.mockResolvedValue(
      ok("online", overview({ rows })),
    );
    await renderPage();
    const table = screen.getByRole("table", {
      name: /ranked by XP earned all time/,
    });
    const body = within(table).getAllByRole("row").slice(1);
    expect(body).toHaveLength(3);

    // 450 XP: level 3 (needs 400), next level at 900.
    const ada = within(body[0]!);
    expect(ada.getByRole("rowheader")).toHaveTextContent("ada");
    expect(body[0]).toHaveTextContent("1");
    expect(body[0]).toHaveTextContent("450");
    const bar = ada.getByRole("progressbar", {
      name: /ada: progress to level 4/,
    });
    const lvl = levelForXp(450);
    expect(lvl.level).toBe(3);
    expect(bar).toHaveAttribute("aria-valuemin", "0");
    expect(bar).toHaveAttribute("aria-valuemax", "100");
    expect(bar).toHaveAttribute("aria-valuenow", String(lvl.progressPercent));
    expect(within(body[0]!).getAllByRole("cell")[1]).toHaveTextContent("3");

    // 90 XP: level 1, not zero.
    expect(within(body[1]!).getAllByRole("cell")[1]).toHaveTextContent("1");
    expect(within(body[2]!).getByRole("progressbar")).toHaveAttribute(
      "aria-valuenow",
      "0",
    );
    expect(screen.queryByText("XP in period")).not.toBeInTheDocument();
  });

  it("shows the XP of the period for 7-day and 30-day rankings", async () => {
    mocks.getLeaderboardPage.mockResolvedValue(
      ok(
        "online",
        overview({
          period: "7d",
          rows: [row(1, "ada", 450, 120), row(2, "grace", 90, 40)],
        }),
      ),
    );
    await renderPage({ period: "7d" });
    expect(
      screen.getByRole("table", { name: /last 7 days/ }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("columnheader", { name: "XP in period" }),
    ).toBeInTheDocument();
    expect(screen.getByRole("row", { name: /ada/ })).toHaveTextContent("120");
  });

  it("marks the active period tab and links to the others from page 1", async () => {
    mocks.getLeaderboardPage.mockResolvedValue(
      ok("online", overview({ rows, period: "30d", page: 2 })),
    );
    await renderPage({ period: "30d", page: "2" });
    const nav = screen.getByRole("navigation", { name: "Leaderboard period" });
    expect(
      within(nav).getByRole("link", { name: "Last 30 days" }),
    ).toHaveAttribute("aria-current", "page");
    expect(within(nav).getByRole("link", { name: "All time" })).toHaveAttribute(
      "href",
      "/leaderboard?period=lifetime&page=1",
    );
    expect(
      within(nav).getByRole("link", { name: "Last 7 days" }),
    ).toHaveAttribute("href", "/leaderboard?period=7d&page=1");
  });

  it("paginates: previous and next only where they exist", async () => {
    mocks.getLeaderboardPage.mockResolvedValue(
      ok("online", overview({ rows, page: 2, hasNextPage: true })),
    );
    await renderPage({ page: "2" });
    const pager = screen.getByRole("navigation", { name: "Pagination" });
    expect(
      within(pager).getByRole("link", { name: "Previous page" }),
    ).toHaveAttribute("href", "/leaderboard?period=lifetime&page=1");
    expect(
      within(pager).getByRole("link", { name: "Next page" }),
    ).toHaveAttribute("href", "/leaderboard?period=lifetime&page=3");
  });

  it("shows no pager for a single page", async () => {
    mocks.getLeaderboardPage.mockResolvedValue(
      ok("online", overview({ rows })),
    );
    await renderPage();
    expect(
      screen.queryByRole("navigation", { name: "Pagination" }),
    ).not.toBeInTheDocument();
  });

  it("offers a way back when the page is past the end", async () => {
    mocks.getLeaderboardPage.mockResolvedValue(
      ok("online", overview({ page: 9 })),
    );
    await renderPage({ page: "9" });
    expect(screen.getByText("No members on this page")).toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: "Back to page 1" }),
    ).toHaveAttribute("href", "/leaderboard?period=lifetime&page=1");
  });

  it("an administrator also gets the settings form with the saved values", async () => {
    mocks.getLeaderboardPage.mockResolvedValue(
      ok(
        "online",
        overview({
          rows,
          settings: {
            enabled: true,
            xpPerMessage: 20,
            cooldownSeconds: 90,
            dailyXpCap: 700,
          },
        }),
        "ADMIN",
      ),
    );
    await renderPage();
    expect(screen.getByLabelText("XP enabled")).toBeChecked();
    expect(screen.getByLabelText("XP per message")).toHaveValue(20);
    expect(screen.getByLabelText("Daily XP cap")).toHaveValue(700);
  });
});

describe("/leaderboard: loading", () => {
  it("renders a busy status skeleton", () => {
    render(<Loading />);
    const status = screen.getByRole("status");
    expect(status).toHaveAttribute("aria-busy", "true");
    expect(status).toHaveTextContent("Loading leaderboard...");
  });
});
