// @vitest-environment jsdom
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ createCaseAction: vi.fn() }));
vi.mock("@/features/moderation/actions", () => mocks);

import { CreateCaseForm } from "@/features/moderation/components/create-case-form";

const TARGET = "123456789012345678";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

beforeEach(() => {
  mocks.createCaseAction
    .mockReset()
    .mockImplementation(async (_prev: unknown, data: FormData) => ({
      status: "ok",
      caseId: "case_1",
      requestId: data.get("requestId"),
    }));
});

function setup(botOffline = false) {
  const user = userEvent.setup();
  render(
    <CreateCaseForm communityName="Pixel Guild" botOffline={botOffline} />,
  );
  return user;
}

async function fill(
  user: ReturnType<typeof userEvent.setup>,
  { target = TARGET, reason = "Spamming links" } = {},
) {
  if (target) await user.type(screen.getByLabelText(/Discord user ID/), target);
  if (reason) await user.type(screen.getByLabelText("Reason"), reason);
}

describe("CreateCaseForm", () => {
  it("explains how to copy a Discord user ID", () => {
    setup();
    expect(screen.getByText(/Developer Mode/)).toBeInTheDocument();
    expect(screen.getByText(/Copy User ID/)).toBeInTheDocument();
  });

  it("requires a reason and a valid member id before sending anything", async () => {
    const user = setup();
    await user.click(screen.getByRole("button", { name: "Create warning" }));
    expect(screen.getByText(/Enter a Discord user ID/)).toBeInTheDocument();
    expect(screen.getByText(/Write a reason/)).toBeInTheDocument();
    expect(mocks.createCaseAction).not.toHaveBeenCalled();
  });

  it("sends a warning directly, with a fresh request id and no community id", async () => {
    const user = setup();
    await fill(user);
    await user.click(screen.getByRole("button", { name: "Create warning" }));

    const data = mocks.createCaseAction.mock.calls[0]![1] as FormData;
    expect([...data.keys()].sort()).toEqual([
      "actionType",
      "reason",
      "requestId",
      "targetDiscordId",
    ]);
    expect(data.get("actionType")).toBe("WARN");
    expect(data.get("targetDiscordId")).toBe(TARGET);
    expect(data.get("requestId")).toMatch(UUID);
    expect(await screen.findByRole("status")).toHaveTextContent(
      /bot will apply it within a few seconds/,
    );
    expect(screen.getByRole("link", { name: "View case" })).toHaveAttribute(
      "href",
      "/moderation/cases/case_1",
    );
  });

  it("asks for confirmation before a timeout and shows target, duration, reason and community", async () => {
    const user = setup();
    await user.selectOptions(screen.getByLabelText("Action"), "TIMEOUT");
    await fill(user);
    await user.click(screen.getByRole("button", { name: "Review timeout" }));

    expect(mocks.createCaseAction).not.toHaveBeenCalled();
    const confirm = screen.getByRole("group", { name: "Confirm timeout" });
    expect(confirm).toHaveTextContent("Pixel Guild");
    expect(confirm).toHaveTextContent(TARGET);
    expect(confirm).toHaveTextContent("1 hour");
    expect(confirm).toHaveTextContent("Spamming links");

    await user.click(
      screen.getByRole("button", { name: "Confirm and time out" }),
    );
    const data = mocks.createCaseAction.mock.calls[0]![1] as FormData;
    expect(data.get("actionType")).toBe("TIMEOUT");
    expect(data.get("durationSeconds")).toBe("3600");
    expect(data.has("communityId")).toBe(false);
  });

  it("lets the moderator go back from the confirmation without sending", async () => {
    const user = setup();
    await user.selectOptions(screen.getByLabelText("Action"), "TIMEOUT_REMOVE");
    await fill(user);
    await user.click(screen.getByRole("button", { name: "Review removal" }));
    expect(
      screen.getByRole("group", { name: "Confirm timeout removal" }),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Back" }));
    expect(
      screen.queryByRole("group", { name: /Confirm/ }),
    ).not.toBeInTheDocument();
    expect(mocks.createCaseAction).not.toHaveBeenCalled();
  });

  it("accepts a custom duration within Discord's limits only", async () => {
    const user = setup();
    await user.selectOptions(screen.getByLabelText("Action"), "TIMEOUT");
    await user.selectOptions(screen.getByLabelText("Duration"), "custom");
    await fill(user);
    await user.type(screen.getByLabelText("Custom duration (seconds)"), "59");
    await user.click(screen.getByRole("button", { name: "Review timeout" }));
    expect(screen.getByText("At least 60 seconds")).toBeInTheDocument();
    expect(
      screen.queryByRole("group", { name: /Confirm/ }),
    ).not.toBeInTheDocument();

    await user.clear(screen.getByLabelText("Custom duration (seconds)"));
    await user.type(screen.getByLabelText("Custom duration (seconds)"), "90");
    await user.click(screen.getByRole("button", { name: "Review timeout" }));
    expect(screen.getByRole("group", { name: /Confirm/ })).toHaveTextContent(
      "1 minute 30 seconds",
    );
  });

  it("shows server errors and keeps what was typed", async () => {
    mocks.createCaseAction.mockResolvedValue({
      status: "error",
      message: "A request for this member is already in progress.",
      fieldErrors: {},
    });
    const user = setup();
    await fill(user);
    await user.click(screen.getByRole("button", { name: "Create warning" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      /already in progress/,
    );
    expect(screen.getByLabelText("Reason")).toHaveValue("Spamming links");
  });

  it("starts a new request id after a success", async () => {
    const user = setup();
    await fill(user);
    await user.click(screen.getByRole("button", { name: "Create warning" }));
    await screen.findByRole("status");
    await user.click(screen.getByRole("button", { name: "Create another" }));
    await fill(user);
    await user.click(screen.getByRole("button", { name: "Create warning" }));
    const first = (mocks.createCaseAction.mock.calls[0]![1] as FormData).get(
      "requestId",
    );
    const second = (mocks.createCaseAction.mock.calls[1]![1] as FormData).get(
      "requestId",
    );
    expect(first).not.toBe(second);
  });

  it("warns that requests expire after 10 minutes when the bot is offline", () => {
    setup(true);
    expect(screen.getByRole("status")).toHaveTextContent(/bot is offline/);
    expect(screen.getByRole("status")).toHaveTextContent(/10 minutes/);
  });
});
