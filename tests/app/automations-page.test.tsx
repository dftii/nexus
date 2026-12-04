// @vitest-environment jsdom
import { render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  requireUser: vi.fn(),
  getAutomationsPage: vi.fn(),
  getRuleFormPage: vi.fn(),
  refresh: vi.fn(),
  redirect: vi.fn((path: string) => {
    throw new Error(`NEXT_REDIRECT:${path}`);
  }),
  notFound: vi.fn(() => {
    throw new Error("NEXT_NOT_FOUND");
  }),
}));

vi.mock("next/navigation", () => ({
  redirect: mocks.redirect,
  notFound: mocks.notFound,
  useRouter: () => ({ refresh: mocks.refresh }),
}));
vi.mock("@/server/auth", () => ({ requireUser: mocks.requireUser }));
vi.mock("@/server/automations", async () => ({
  getAutomationsPage: mocks.getAutomationsPage,
  getRuleFormPage: mocks.getRuleFormPage,
  canManageAutomations: (role: string) => role === "OWNER" || role === "ADMIN",
}));
// The client controls call server actions; they are covered in their own tests.
vi.mock("@/features/automations/actions", () => ({
  saveRuleAction: vi.fn(),
  toggleRuleAction: vi.fn(),
  deleteRuleAction: vi.fn(),
  resolveExecutionAction: vi.fn(),
}));

import AutomationsPage from "@/app/(app)/(protected)/automations/page";
import EditRulePage from "@/app/(app)/(protected)/automations/[id]/edit/page";
import NewRulePage from "@/app/(app)/(protected)/automations/new/page";
import { RuleFormPage } from "@/features/automations/rule-form-page";
import { EXECUTION_ERROR_MESSAGES } from "@/lib/automations";

const NOW = new Date();
const TODAY = new Date(
  Date.UTC(NOW.getUTCFullYear(), NOW.getUTCMonth(), NOW.getUTCDate()),
);
const GUILD = "111111111111111111";
const GENERAL = "100000000000000001";
const QUIET = "100000000000000002";
const GONE = "100000000000000003";
const user = { id: "user_1", name: "Ada", image: null };

const community = (role = "OWNER") => ({
  id: "com_1",
  discordGuildId: GUILD,
  name: "Pixel Guild",
  iconUrl: null,
  role,
  botConnected: true,
});
const bot = (status: "not_installed" | "offline" | "online") => ({
  status,
  connectedAt: status === "not_installed" ? null : TODAY,
  lastSeenAt: status === "online" ? NOW : status === "offline" ? TODAY : null,
});

const channels = [
  { id: GENERAL, name: "general", type: 0, botCanSend: true, deleted: false },
  { id: QUIET, name: "quiet", type: 0, botCanSend: false, deleted: false },
  { id: GONE, name: "gone", type: 0, botCanSend: null, deleted: true },
];

function rule(id: string, name: string, extra: Record<string, unknown> = {}) {
  return {
    id,
    name,
    enabled: true,
    config: {
      trigger: { threshold: 100, window: "UTC_DAY", channelId: null },
      action: { channelId: GENERAL, content: "We hit 100 messages!" },
    },
    lastExecution: null,
    ...extra,
  };
}

function execution(id: string, status: string, extra = {}) {
  return {
    id,
    ruleId: "r1",
    ruleName: "Busy day",
    status,
    windowStart: TODAY,
    triggerCount: 120,
    attempts: 1,
    retryable: false,
    channelId: GENERAL,
    messageId: null,
    errorCode: null,
    resolvedAt: null,
    createdAt: NOW,
    ...extra,
  };
}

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

const overview = (over: Record<string, unknown> = {}) => ({
  rules: [],
  executions: [],
  channels,
  ...over,
});

async function renderList() {
  render(await AutomationsPage());
}

beforeEach(() => {
  vi.stubEnv("AUTH_SECRET", "test-secret-value");
  vi.stubEnv("AUTH_DISCORD_ID", "123456789012345678");
  vi.stubEnv("AUTH_DISCORD_SECRET", "test-client-secret-value");
  mocks.requireUser.mockReset().mockResolvedValue(user);
  mocks.getAutomationsPage.mockReset().mockResolvedValue(null);
  mocks.getRuleFormPage.mockReset().mockResolvedValue(null);
  mocks.redirect.mockClear();
  mocks.notFound.mockClear();
});
afterEach(() => vi.unstubAllEnvs());

describe("/automations: gate", () => {
  it("lets requireUser redirect a visitor and reads nothing else", async () => {
    mocks.requireUser.mockRejectedValue(new Error("NEXT_REDIRECT:/login"));
    await expect(renderList()).rejects.toThrow("NEXT_REDIRECT:/login");
    expect(mocks.getAutomationsPage).not.toHaveBeenCalled();
  });

  it("redirects to /onboarding without a community", async () => {
    await expect(renderList()).rejects.toThrow("NEXT_REDIRECT:/onboarding");
  });

  it("queries only with the signed-in user's id (never a community id)", async () => {
    mocks.getAutomationsPage.mockResolvedValue(ok("online", overview()));
    await renderList();
    expect(mocks.getAutomationsPage).toHaveBeenCalledWith(
      "user_1",
      expect.any(Date),
    );
  });

  it("shows a retryable error when the database fails", async () => {
    mocks.getAutomationsPage.mockResolvedValue({
      status: "error",
      community: community(),
    });
    await renderList();
    expect(screen.getByRole("alert")).toHaveTextContent(/couldn't load/);
    expect(screen.getByRole("link", { name: /Try again/ })).toHaveAttribute(
      "href",
      "/automations",
    );
  });

  it.each(["MODERATOR", "MEMBER"])(
    "shows a clear 'not allowed' state to a %s, with no rules",
    async (role) => {
      mocks.getAutomationsPage.mockResolvedValue(ok("online", null, role));
      await renderList();
      expect(
        screen.getByText("Automations are for owners and administrators"),
      ).toBeInTheDocument();
      expect(screen.queryByText("Rules")).not.toBeInTheDocument();
      expect(screen.queryByText("New rule")).not.toBeInTheDocument();
    },
  );

  it("shows the install panel when the bot is not installed", async () => {
    mocks.getAutomationsPage.mockResolvedValue(ok("not_installed", null));
    await renderList();
    expect(
      screen.getByText("Add the NEXUS bot to Pixel Guild"),
    ).toBeInTheDocument();
    expect(screen.queryByText("Execution history")).not.toBeInTheDocument();
  });
});

describe("/automations: content", () => {
  it("explains the trigger, the action and the recorded-messages limitation", async () => {
    mocks.getAutomationsPage.mockResolvedValue(ok("online", overview()));
    await renderList();
    const how = screen.getByRole("region", { name: "How rules work" });
    expect(how).toHaveTextContent(/Trigger: message threshold/);
    expect(how).toHaveTextContent(/Action: send a message/);
    expect(how).toHaveTextContent(/recorded/);
    expect(how).toHaveTextContent(/not every message/i);
    expect(how).toHaveTextContent(/at most once per UTC day/);
    expect(how).toHaveTextContent(/never mentions anyone/);
  });

  it("explains permissions, re-authorization and overrides, with the invite link", async () => {
    mocks.getAutomationsPage.mockResolvedValue(ok("online", overview()));
    await renderList();
    const perms = screen.getByRole("region", { name: "Bot permissions" });
    expect(perms).toHaveTextContent(/View Channels and Send Messages/);
    expect(perms).toHaveTextContent(/Moderate Members/);
    expect(perms).toHaveTextContent(
      /does not have Send Messages or Moderate Members yet/,
    );
    expect(perms).toHaveTextContent(/sit above/);
    expect(perms).toHaveTextContent(/re-authorize/);
    expect(perms).toHaveTextContent(/Server Settings/);
    expect(perms).toHaveTextContent(/overrides/);
    expect(
      within(perms).getByRole("link", { name: /Re-authorize the bot/ }),
    ).toHaveAttribute(
      "href",
      `https://discord.com/oauth2/authorize?client_id=123456789012345678&scope=bot&permissions=1099511630848&guild_id=${GUILD}&disable_guild_select=true`,
    );
    // Only QUIET is a sendable channel the bot cannot post in (GONE is deleted).
    expect(perms).toHaveTextContent("The bot cannot post in 1 channel");
  });

  it("says so when the invite link is unavailable", async () => {
    vi.stubEnv("AUTH_DISCORD_ID", "");
    mocks.getAutomationsPage.mockResolvedValue(ok("online", overview()));
    await renderList();
    expect(
      screen.queryByRole("link", { name: /Re-authorize/ }),
    ).not.toBeInTheDocument();
    expect(screen.getByText(/invite link is unavailable/)).toBeInTheDocument();
  });

  it("shows empty states for no rules and no executions", async () => {
    mocks.getAutomationsPage.mockResolvedValue(ok("online", overview()));
    await renderList();
    expect(screen.getByText("No rules yet")).toBeInTheDocument();
    expect(screen.getByText("Nothing has run yet")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /New rule/ })).toHaveAttribute(
      "href",
      "/automations/new",
    );
  });

  it("lists rules with trigger summary, target channel, badges and last result", async () => {
    mocks.getAutomationsPage.mockResolvedValue(
      ok(
        "online",
        overview({
          rules: [
            rule("r1", "Busy day", {
              lastExecution: execution("e1", "FAILED", {
                errorCode: "MISSING_PERMISSIONS",
              }),
            }),
            rule("r2", "Quiet one", {
              enabled: false,
              config: {
                trigger: {
                  threshold: 5,
                  window: "UTC_DAY",
                  channelId: GENERAL,
                },
                action: { channelId: QUIET, content: "x" },
              },
            }),
            rule("r3", "Broken", { config: null }),
          ],
        }),
      ),
    );
    await renderList();

    const items = screen
      .getAllByRole("listitem")
      .filter((li) => within(li).queryByRole("heading", { level: 4 }));
    expect(items).toHaveLength(3);

    const busy = items[0]!;
    expect(busy).toHaveTextContent("Busy day");
    expect(within(busy).getByText("Enabled")).toBeInTheDocument();
    expect(busy).toHaveTextContent(
      "When at least 100 messages are recorded in a UTC day in any channel, post a message in #general.",
    );
    expect(within(busy).getByText("Failed")).toBeInTheDocument();
    expect(busy).toHaveTextContent(
      EXECUTION_ERROR_MESSAGES.MISSING_PERMISSIONS,
    );

    const quiet = items[1]!;
    expect(within(quiet).getByText("Paused")).toBeInTheDocument();
    expect(quiet).toHaveTextContent("in #general, post a message in #quiet");
    expect(quiet).toHaveTextContent("It has not fired yet.");
    expect(quiet).toHaveTextContent("The bot can't post in this channel");
    expect(
      within(quiet).getByRole("button", { name: /Resume/ }),
    ).toBeInTheDocument();

    const broken = items[2]!;
    expect(within(broken).getByText("Invalid")).toBeInTheDocument();
    expect(broken).toHaveTextContent(/no longer valid/);
  });

  it("shows every execution status with safe text, never the stored message", async () => {
    mocks.getAutomationsPage.mockResolvedValue(
      ok(
        "online",
        overview({
          executions: [
            execution("e1", "PENDING"),
            execution("e2", "RUNNING"),
            execution("e3", "SUCCEEDED", { messageId: "555555555555555555" }),
            execution("e4", "FAILED", {
              errorCode: "RATE_LIMITED",
              errorMessage: "SECRET TOKEN LEAK",
            }),
            execution("e5", "FAILED", { errorCode: "SOMETHING_ODD" }),
            execution("e6", "UNCERTAIN", { errorCode: "SEND_UNCONFIRMED" }),
          ],
        }),
      ),
    );
    await renderList();
    const history = screen.getByRole("region", { name: "Execution history" });
    const rows = within(history).getAllByRole("listitem");
    expect(rows).toHaveLength(6);
    for (const label of [
      "Pending",
      "Sending",
      "Sent",
      "Failed",
      "Unconfirmed",
    ]) {
      expect(within(history).getAllByText(label).length).toBeGreaterThan(0);
    }
    expect(rows[2]).toHaveTextContent("Discord message 555555555555555555");
    expect(within(rows[2]!).queryByRole("link")).not.toBeInTheDocument();
    expect(rows[3]).toHaveTextContent(EXECUTION_ERROR_MESSAGES.RATE_LIMITED);
    expect(rows[4]).toHaveTextContent("The execution did not complete.");
    expect(rows[5]).toHaveTextContent(
      EXECUTION_ERROR_MESSAGES.SEND_UNCONFIRMED,
    );
    expect(rows[0]).toHaveTextContent("120 messages recorded");
    expect(rows[0]).toHaveTextContent("#general");
    expect(document.body).not.toHaveTextContent("SECRET TOKEN LEAK");
  });

  it("offers the decision on an unresolved UNCERTAIN execution, retry only the same UTC day", async () => {
    const yesterday = new Date(TODAY.getTime() - 24 * 3600 * 1000);
    mocks.getAutomationsPage.mockResolvedValue(
      ok(
        "online",
        overview({
          executions: [
            execution("today", "UNCERTAIN"),
            execution("old", "UNCERTAIN", { windowStart: yesterday }),
            execution("spent", "UNCERTAIN", { attempts: 3 }),
            execution("done", "UNCERTAIN", { resolvedAt: NOW }),
          ],
        }),
      ),
    );
    await renderList();
    const rows = within(
      screen.getByRole("region", { name: "Execution history" }),
    ).getAllByRole("listitem");
    expect(
      within(rows[0]!).getByRole("button", { name: "It was sent" }),
    ).toBeInTheDocument();
    expect(
      within(rows[0]!).getByRole("button", { name: "Allow a retry" }),
    ).toBeInTheDocument();
    expect(
      within(rows[1]!).getByRole("button", { name: "It was sent" }),
    ).toBeInTheDocument();
    expect(
      within(rows[1]!).queryByRole("button", { name: "Allow a retry" }),
    ).not.toBeInTheDocument();
    expect(
      within(rows[2]!).queryByRole("button", { name: "Allow a retry" }),
    ).not.toBeInTheDocument();
    expect(within(rows[3]!).queryByRole("button")).not.toBeInTheDocument();
    expect(rows[3]).toHaveTextContent(/administrator reviewed it/);
  });

  it("warns when the bot is offline", async () => {
    mocks.getAutomationsPage.mockResolvedValue(ok("offline", overview()));
    await renderList();
    expect(
      screen.getByText("The bot is installed but not reporting"),
    ).toBeInTheDocument();
  });

  it("hides the New rule button at the 25-rule limit", async () => {
    const rules = Array.from({ length: 25 }, (_, i) =>
      rule(`r${i}`, `Rule ${i}`),
    );
    mocks.getAutomationsPage.mockResolvedValue(
      ok("online", overview({ rules })),
    );
    await renderList();
    expect(
      screen.queryByRole("link", { name: /New rule/ }),
    ).not.toBeInTheDocument();
    expect(screen.getByText(/Limit of 25 rules reached/)).toBeInTheDocument();
  });
});

describe("/automations/new and /automations/[id]/edit", () => {
  const form = (rule: unknown, role = "OWNER", status = "online" as const) => ({
    ...ok(status, { rule, channels: channels.filter((c) => !c.deleted) }, role),
  });
  const renderNew = async () => render(await RuleFormPage({ ruleId: null }));
  const renderEdit = async (id = "r1") =>
    render(await RuleFormPage({ ruleId: id }));

  it("the route files pass the right rule id (the URL is the only input)", async () => {
    expect(NewRulePage().props.ruleId).toBeNull();
    expect(
      (await EditRulePage({ params: Promise.resolve({ id: "r9" }) })).props
        .ruleId,
    ).toBe("r9");
  });

  it("renders the empty create form for an administrator", async () => {
    mocks.getRuleFormPage.mockResolvedValue(form(null, "ADMIN"));
    await renderNew();
    expect(mocks.getRuleFormPage).toHaveBeenCalledWith("user_1", null);
    expect(
      screen.getByRole("heading", { name: "New rule" }),
    ).toBeInTheDocument();
    expect(screen.getByLabelText("Name")).toHaveValue("");
    expect(screen.getByRole("button", { name: "Create rule" })).toBeEnabled();
  });

  it("prefills the edit form from the saved rule", async () => {
    mocks.getRuleFormPage.mockResolvedValue(form(rule("r1", "Busy day")));
    await renderEdit();
    expect(mocks.getRuleFormPage).toHaveBeenCalledWith("user_1", "r1");
    expect(
      screen.getByRole("heading", { name: "Edit rule" }),
    ).toBeInTheDocument();
    expect(screen.getByLabelText("Name")).toHaveValue("Busy day");
    expect(screen.getByLabelText("Recorded messages in a UTC day")).toHaveValue(
      100,
    );
    expect(screen.getByLabelText("Post in")).toHaveValue(GENERAL);
    expect(screen.getByLabelText("Message")).toHaveValue(
      "We hit 100 messages!",
    );
    expect(
      screen.getByRole("button", { name: "Save changes" }),
    ).toBeInTheDocument();
  });

  it("answers 404 for a rule id of another community (or one that does not exist)", async () => {
    mocks.getRuleFormPage.mockResolvedValue(form(null));
    await expect(renderEdit("someone-elses")).rejects.toThrow("NEXT_NOT_FOUND");
  });

  it.each(["MODERATOR", "MEMBER"])("forbids a %s", async (role) => {
    mocks.getRuleFormPage.mockResolvedValue(form(null, role));
    await renderNew();
    expect(
      screen.getByText("Automations are for owners and administrators"),
    ).toBeInTheDocument();
    expect(screen.queryByLabelText("Name")).not.toBeInTheDocument();
  });

  it("redirects to onboarding without a community, shows the install panel without a bot", async () => {
    await expect(renderNew()).rejects.toThrow("NEXT_REDIRECT:/onboarding");
    mocks.getRuleFormPage.mockResolvedValue(ok("not_installed", null));
    await renderNew();
    expect(
      screen.getByText("Add the NEXUS bot to Pixel Guild"),
    ).toBeInTheDocument();
  });

  it("shows the database error with a retry link to the same form", async () => {
    mocks.getRuleFormPage.mockResolvedValue({
      status: "error",
      community: community(),
    });
    await renderEdit("r1");
    expect(screen.getByRole("link", { name: /Try again/ })).toHaveAttribute(
      "href",
      "/automations/r1/edit",
    );
  });

  it("disables the form when the bot has seen no text channel", async () => {
    mocks.getRuleFormPage.mockResolvedValue({
      ...ok("online", { rule: null, channels: [] }),
    });
    await renderNew();
    expect(screen.getByRole("status")).toHaveTextContent(/Start the bot/);
    expect(screen.getByRole("button", { name: "Create rule" })).toBeDisabled();
  });
});
