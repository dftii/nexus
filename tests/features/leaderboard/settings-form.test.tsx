// @vitest-environment jsdom
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ saveSettingsAction: vi.fn() }));
vi.mock("@/features/leaderboard/actions", () => mocks);

import { SettingsForm } from "@/features/leaderboard/components/settings-form";
import { DEFAULT_ENGAGEMENT_SETTINGS } from "@/lib/engagement";

beforeEach(() => {
  mocks.saveSettingsAction.mockReset().mockResolvedValue({ status: "ok" });
});

describe("SettingsForm", () => {
  it("starts from the given settings, XP off", () => {
    render(<SettingsForm initial={DEFAULT_ENGAGEMENT_SETTINGS} />);
    expect(screen.getByLabelText("XP enabled")).not.toBeChecked();
    expect(screen.getByLabelText("XP per message")).toHaveValue(10);
    expect(screen.getByLabelText("Cooldown (seconds)")).toHaveValue(60);
    expect(screen.getByLabelText("Daily XP cap")).toHaveValue(500);
    expect(
      screen.getByText(/earlier messages never earn XP/),
    ).toBeInTheDocument();
  });

  it("submits the edited values as form data", async () => {
    const user = userEvent.setup();
    render(<SettingsForm initial={DEFAULT_ENGAGEMENT_SETTINGS} />);
    await user.click(screen.getByLabelText("XP enabled"));
    await user.clear(screen.getByLabelText("XP per message"));
    await user.type(screen.getByLabelText("XP per message"), "25");
    await user.click(screen.getByRole("button", { name: "Save settings" }));

    const data = mocks.saveSettingsAction.mock.calls[0]![1] as FormData;
    expect(data.get("enabled")).toBe("on");
    expect(data.get("xpPerMessage")).toBe("25");
    expect(data.get("cooldownSeconds")).toBe("60");
    expect(data.get("dailyXpCap")).toBe("500");
    expect(await screen.findByRole("status")).toHaveTextContent(
      "Settings saved.",
    );
  });

  it("shows server field errors next to the field and keeps what was typed", async () => {
    mocks.saveSettingsAction.mockResolvedValue({
      status: "error",
      code: "invalid",
      message: "Some fields need attention. Check the messages below.",
      fieldErrors: { xpPerMessage: "At most 100" },
    });
    const user = userEvent.setup();
    render(<SettingsForm initial={DEFAULT_ENGAGEMENT_SETTINGS} />);
    await user.clear(screen.getByLabelText("XP per message"));
    await user.type(screen.getByLabelText("XP per message"), "500");
    await user.click(screen.getByRole("button", { name: "Save settings" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      /need attention/,
    );
    const field = screen.getByLabelText("XP per message");
    expect(field).toHaveValue(500);
    expect(field).toHaveAttribute("aria-invalid", "true");
    expect(field).toHaveAccessibleDescription(/At most 100/);
  });
});
