// @vitest-environment jsdom
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  toggleRuleAction: vi.fn(),
  deleteRuleAction: vi.fn(),
  resolveExecutionAction: vi.fn(),
}));
vi.mock("@/features/automations/actions", () => mocks);

import { ExecutionResolve } from "@/features/automations/components/execution-resolve";
import { RuleControls } from "@/features/automations/components/rule-controls";

const ok = { status: "ok" };

beforeEach(() => {
  for (const m of Object.values(mocks)) m.mockReset().mockResolvedValue(ok);
});

describe("RuleControls", () => {
  it("links to the edit page and names the rule for screen readers", () => {
    render(<RuleControls ruleId="r1" ruleName="Busy day" enabled />);
    expect(screen.getByRole("link", { name: "Edit Busy day" })).toHaveAttribute(
      "href",
      "/automations/r1/edit",
    );
    expect(
      screen.getByRole("button", { name: "Pause Busy day" }),
    ).toBeInTheDocument();
  });

  it("pauses an enabled rule and resumes a paused one", async () => {
    const user = userEvent.setup();
    const { unmount } = render(
      <RuleControls ruleId="r1" ruleName="A" enabled />,
    );
    await user.click(screen.getByRole("button", { name: /Pause/ }));
    let data = mocks.toggleRuleAction.mock.calls[0]![1] as FormData;
    expect(data.get("ruleId")).toBe("r1");
    expect(data.get("enabled")).toBe("false");
    unmount();

    render(<RuleControls ruleId="r1" ruleName="A" enabled={false} />);
    await user.click(screen.getByRole("button", { name: /Resume/ }));
    data = mocks.toggleRuleAction.mock.calls[1]![1] as FormData;
    expect(data.get("enabled")).toBe("true");
  });

  it("deletes only after a second, explicit confirmation", async () => {
    const user = userEvent.setup();
    render(<RuleControls ruleId="r1" ruleName="Busy day" enabled />);

    await user.click(screen.getByRole("button", { name: "Delete Busy day" }));
    expect(mocks.deleteRuleAction).not.toHaveBeenCalled();
    expect(
      screen.getByRole("group", { name: "Confirm deleting Busy day" }),
    ).toHaveTextContent(/execution history/);

    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(mocks.deleteRuleAction).not.toHaveBeenCalled();
    expect(
      screen.getByRole("button", { name: "Delete Busy day" }),
    ).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Delete Busy day" }));
    await user.click(screen.getByRole("button", { name: "Yes, delete" }));
    expect(mocks.deleteRuleAction).toHaveBeenCalledTimes(1);
    expect(
      (mocks.deleteRuleAction.mock.calls[0]![1] as FormData).get("ruleId"),
    ).toBe("r1");
  });

  it("shows the failure message", async () => {
    mocks.toggleRuleAction.mockResolvedValue({
      status: "error",
      message: "That rule or execution no longer exists. Refresh the page.",
    });
    const user = userEvent.setup();
    render(<RuleControls ruleId="r1" ruleName="A" enabled />);
    await user.click(screen.getByRole("button", { name: /Pause/ }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      /no longer exists/,
    );
  });
});

describe("ExecutionResolve", () => {
  it("sends the chosen decision for the execution", async () => {
    const user = userEvent.setup();
    render(<ExecutionResolve executionId="e1" canRetry />);
    await user.click(screen.getByRole("button", { name: "It was sent" }));
    let data = mocks.resolveExecutionAction.mock.calls[0]![1] as FormData;
    expect(data.get("executionId")).toBe("e1");
    expect(data.get("choice")).toBe("sent");

    await user.click(screen.getByRole("button", { name: "Allow a retry" }));
    data = mocks.resolveExecutionAction.mock.calls[1]![1] as FormData;
    expect(data.get("choice")).toBe("retry");
  });

  it("does not offer a retry when it is no longer possible", () => {
    render(<ExecutionResolve executionId="e1" canRetry={false} />);
    expect(
      screen.queryByRole("button", { name: "Allow a retry" }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "It was sent" }),
    ).toBeInTheDocument();
  });

  it("shows the failure message", async () => {
    mocks.resolveExecutionAction.mockResolvedValue({
      status: "error",
      message: "This execution was already resolved.",
    });
    const user = userEvent.setup();
    render(<ExecutionResolve executionId="e1" canRetry />);
    await user.click(screen.getByRole("button", { name: "It was sent" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      /already resolved/,
    );
  });
});
