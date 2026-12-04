// @vitest-environment jsdom
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ saveRuleAction: vi.fn() }));
vi.mock("@/features/automations/actions", () => ({
  saveRuleAction: mocks.saveRuleAction,
}));

import { RuleForm } from "@/features/automations/components/rule-form";
import type { RuleFormValues } from "@/features/automations/form-values";
import type { ChannelOption } from "@/server/automations";

const GENERAL = "100000000000000001";
const NEWS = "100000000000000002";
const VOICE = "100000000000000003";
const QUIET = "100000000000000004";

const channels: ChannelOption[] = [
  { id: GENERAL, name: "general", type: 0, botCanSend: true, deleted: false },
  { id: NEWS, name: "news", type: 5, botCanSend: null, deleted: false },
  { id: VOICE, name: "lounge", type: 2, botCanSend: null, deleted: false },
  { id: QUIET, name: "quiet", type: 0, botCanSend: false, deleted: false },
];
const blank: RuleFormValues = {
  name: "",
  enabled: true,
  threshold: "100",
  triggerChannelId: "",
  actionChannelId: "",
  content: "",
};

function renderForm(
  props: Partial<{
    ruleId: string | null;
    initial: RuleFormValues;
    channels: ChannelOption[];
  }> = {},
) {
  const user = userEvent.setup();
  render(
    <RuleForm
      ruleId={props.ruleId ?? null}
      initial={props.initial ?? blank}
      channels={props.channels ?? channels}
    />,
  );
  return user;
}

const field = (name: string | RegExp) => screen.getByLabelText(name);

beforeEach(() => {
  mocks.saveRuleAction.mockReset().mockResolvedValue({ status: "idle" });
});

describe("RuleForm: channel selectors", () => {
  it("offers only text and announcement channels as the target, with bot hints", () => {
    renderForm();
    const target = within(field("Post in"));
    const labels = target.getAllByRole("option").map((o) => o.textContent);
    expect(labels).toEqual([
      "Choose a channel",
      "#general",
      "#news (permission unknown)",
      "#quiet (bot can't post here)",
    ]);
    expect(target.queryByText(/lounge/)).not.toBeInTheDocument();
  });

  it("offers every channel (and 'Every channel') for the count filter", () => {
    renderForm();
    const labels = within(field("Count messages in"))
      .getAllByRole("option")
      .map((o) => o.textContent);
    expect(labels).toEqual([
      "Every channel",
      "#general",
      "#news",
      "#lounge",
      "#quiet",
    ]);
  });

  it("has no free-text channel input", () => {
    renderForm();
    expect(field("Post in").tagName).toBe("SELECT");
    expect(field("Count messages in").tagName).toBe("SELECT");
  });

  it("explains when the bot cannot post in the selected channel", async () => {
    const user = renderForm();
    await user.selectOptions(field("Post in"), QUIET);
    expect(field("Post in")).toHaveAccessibleDescription(
      /bot can't post in this channel/,
    );
    await user.selectOptions(field("Post in"), GENERAL);
    expect(field("Post in")).not.toHaveAttribute("aria-describedby");
  });

  it("forgets a saved channel that is no longer offered", () => {
    renderForm({
      ruleId: "r1",
      initial: { ...blank, actionChannelId: "999999999999999999" },
    });
    expect(field("Post in")).toHaveValue("");
  });

  it("is disabled, with an explanation, when the bot has seen no text channel", async () => {
    const user = renderForm({ channels: [channels[2]!] });
    expect(screen.getByRole("status")).toHaveTextContent(/Start the bot/);
    expect(field("Name")).toBeDisabled();
    expect(screen.getByRole("button", { name: "Create rule" })).toBeDisabled();
    await user.click(screen.getByRole("button", { name: "Create rule" }));
    expect(mocks.saveRuleAction).not.toHaveBeenCalled();
  });
});

describe("RuleForm: client validation", () => {
  it("shows linked errors, focuses the first invalid field and does not submit", async () => {
    const user = renderForm({ initial: { ...blank, threshold: "0" } });
    await user.click(screen.getByRole("button", { name: "Create rule" }));

    expect(mocks.saveRuleAction).not.toHaveBeenCalled();
    const name = field("Name");
    expect(name).toHaveFocus();
    expect(name).toHaveAttribute("aria-invalid", "true");
    expect(name).toHaveAccessibleDescription(/Give the rule a name/);
    expect(field("Recorded messages in a UTC day")).toHaveAccessibleDescription(
      /at least 1/,
    );
    expect(field("Post in")).toHaveAccessibleDescription(/Pick a channel/);
    expect(field("Message")).toHaveAccessibleDescription(
      /Write the message to send/,
    );
  });

  it("submits valid values as FormData and shows the pending state", async () => {
    let finish!: () => void;
    mocks.saveRuleAction.mockImplementation(
      () =>
        new Promise((resolve) => (finish = () => resolve({ status: "idle" }))),
    );
    const user = renderForm({ ruleId: "r1" });
    await user.type(field("Name"), "Busy day");
    await user.clear(field("Recorded messages in a UTC day"));
    await user.type(field("Recorded messages in a UTC day"), "25");
    await user.selectOptions(field("Count messages in"), VOICE);
    await user.selectOptions(field("Post in"), NEWS);
    await user.type(field("Message"), "We are busy!");
    await user.click(screen.getByRole("checkbox"));
    await user.click(screen.getByRole("button", { name: "Save changes" }));

    expect(mocks.saveRuleAction).toHaveBeenCalledTimes(1);
    const data = mocks.saveRuleAction.mock.calls[0]![1] as FormData;
    expect(Object.fromEntries(data.entries())).toEqual({
      ruleId: "r1",
      name: "Busy day",
      threshold: "25",
      triggerChannelId: VOICE,
      actionChannelId: NEWS,
      content: "We are busy!",
    });
    expect(screen.getByRole("button", { name: /Saving/ })).toBeDisabled();
    finish();
  });

  it("sends 'enabled' only when checked and no ruleId when creating", async () => {
    const user = renderForm({
      initial: { ...blank, name: "A", actionChannelId: GENERAL, content: "x" },
    });
    await user.click(screen.getByRole("button", { name: "Create rule" }));
    const data = mocks.saveRuleAction.mock.calls[0]![1] as FormData;
    expect(data.get("enabled")).toBe("on");
    expect(data.has("ruleId")).toBe(false);
  });
});

describe("RuleForm: server answers", () => {
  it("shows the server's field errors and message, linked and announced", async () => {
    mocks.saveRuleAction.mockResolvedValue({
      status: "error",
      code: "duplicate_name",
      message: "A rule with this name already exists. Pick another name.",
      fieldErrors: { name: "A rule with this name already exists" },
    });
    const user = renderForm({
      initial: {
        ...blank,
        name: "Busy",
        actionChannelId: GENERAL,
        content: "x",
      },
    });
    await user.click(screen.getByRole("button", { name: "Create rule" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      /Pick another name/,
    );
    expect(field("Name")).toHaveAccessibleDescription(/already exists/);
    expect(field("Name")).toHaveFocus();
    // The typed values survive the failed save.
    expect(field("Name")).toHaveValue("Busy");
    expect(field("Message")).toHaveValue("x");
  });
});
