import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  requireUser: vi.fn(),
  saveRule: vi.fn(),
  setRuleEnabled: vi.fn(),
  deleteRule: vi.fn(),
  resolveExecution: vi.fn(),
  revalidatePath: vi.fn(),
  redirect: vi.fn((path: string) => {
    throw new Error(`NEXT_REDIRECT:${path}`);
  }),
}));
vi.mock("next/cache", () => ({ revalidatePath: mocks.revalidatePath }));
vi.mock("next/navigation", () => ({ redirect: mocks.redirect }));
vi.mock("@/server/auth", () => ({ requireUser: mocks.requireUser }));
vi.mock("@/server/automations", () => ({
  saveRule: mocks.saveRule,
  setRuleEnabled: mocks.setRuleEnabled,
  deleteRule: mocks.deleteRule,
  resolveExecution: mocks.resolveExecution,
}));

import {
  deleteRuleAction,
  resolveExecutionAction,
  saveRuleAction,
  toggleRuleAction,
} from "@/features/automations/actions";
import { AUTOMATION_ERROR_MESSAGES } from "@/features/automations/messages";
import type { AutomationErrorCode } from "@/server/automations";

const IDLE = { status: "idle" } as const;
const form = (entries: Record<string, string>) => {
  const data = new FormData();
  for (const [k, v] of Object.entries(entries)) data.set(k, v);
  return data;
};
const FIELDS = {
  name: "Busy day",
  enabled: "on",
  threshold: "50",
  triggerChannelId: "",
  actionChannelId: "100000000000000001",
  content: "Hello",
};

beforeEach(() => {
  for (const m of Object.values(mocks)) m.mockReset();
  mocks.redirect.mockImplementation((path: string) => {
    throw new Error(`NEXT_REDIRECT:${path}`);
  });
  mocks.requireUser.mockResolvedValue({ id: "user_1" });
  mocks.saveRule.mockResolvedValue({ status: "ok" });
  mocks.setRuleEnabled.mockResolvedValue({ status: "ok" });
  mocks.deleteRule.mockResolvedValue({ status: "ok" });
  mocks.resolveExecution.mockResolvedValue({ status: "ok" });
});

describe("saveRuleAction", () => {
  it("passes only the session user and the parsed fields, then redirects", async () => {
    await expect(
      saveRuleAction(
        IDLE,
        // A community id in the form is never read.
        form({ ...FIELDS, communityId: "com_B" }),
      ),
    ).rejects.toThrow("NEXT_REDIRECT:/automations");
    expect(mocks.saveRule).toHaveBeenCalledWith("user_1", null, {
      name: "Busy day",
      enabled: true,
      trigger: { threshold: "50", window: "UTC_DAY", channelId: null },
      action: { channelId: "100000000000000001", content: "Hello" },
    });
    expect(JSON.stringify(mocks.saveRule.mock.calls)).not.toContain("com_B");
    expect(mocks.revalidatePath).toHaveBeenCalledWith("/automations", "layout");
  });

  it("sends the rule id for an update, a trigger channel and an unchecked box", async () => {
    await expect(
      saveRuleAction(
        IDLE,
        form({
          ...FIELDS,
          ruleId: "r1",
          triggerChannelId: "100000000000000002",
          enabled: "",
        }),
      ),
    ).rejects.toThrow("NEXT_REDIRECT");
    const [, ruleId, input] = mocks.saveRule.mock.calls[0]!;
    expect(ruleId).toBe("r1");
    expect(input).toMatchObject({
      enabled: false,
      trigger: { channelId: "100000000000000002" },
    });
  });

  it("returns the friendly message and field errors, without redirecting", async () => {
    mocks.saveRule.mockResolvedValue({
      status: "error",
      code: "duplicate_name",
      fieldErrors: { name: "A rule with this name already exists" },
    });
    const state = await saveRuleAction(IDLE, form(FIELDS));
    expect(state).toEqual({
      status: "error",
      code: "duplicate_name",
      message: AUTOMATION_ERROR_MESSAGES.duplicate_name,
      fieldErrors: { name: "A rule with this name already exists" },
    });
    expect(mocks.redirect).not.toHaveBeenCalled();
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });

  it("ignores non-string form values", async () => {
    const data = new FormData();
    data.set("name", new Blob(["x"]), "x.txt");
    await saveRuleAction(IDLE, data).catch(() => undefined);
    expect(mocks.saveRule.mock.calls[0]![2]).toMatchObject({ name: "" });
  });

  it("lets requireUser redirect a visitor before touching anything", async () => {
    mocks.requireUser.mockRejectedValue(new Error("NEXT_REDIRECT:/login"));
    await expect(saveRuleAction(IDLE, form(FIELDS))).rejects.toThrow("/login");
    expect(mocks.saveRule).not.toHaveBeenCalled();
  });
});

describe("one-click actions", () => {
  it("toggle: the form's 'enabled' is the new state", async () => {
    expect(
      await toggleRuleAction(IDLE, form({ ruleId: "r1", enabled: "false" })),
    ).toEqual({ status: "ok" });
    expect(mocks.setRuleEnabled).toHaveBeenLastCalledWith(
      "user_1",
      "r1",
      false,
    );
    await toggleRuleAction(IDLE, form({ ruleId: "r1", enabled: "true" }));
    expect(mocks.setRuleEnabled).toHaveBeenLastCalledWith("user_1", "r1", true);
    expect(mocks.revalidatePath).toHaveBeenCalledWith("/automations", "layout");
  });

  it("delete and resolve call the server module with the session user", async () => {
    await deleteRuleAction(IDLE, form({ ruleId: "r1" }));
    expect(mocks.deleteRule).toHaveBeenCalledWith("user_1", "r1");
    await resolveExecutionAction(
      IDLE,
      form({ executionId: "e1", choice: "retry" }),
    );
    expect(mocks.resolveExecution).toHaveBeenCalledWith(
      "user_1",
      "e1",
      "retry",
    );
  });

  it("errors become friendly messages and do not revalidate", async () => {
    mocks.deleteRule.mockResolvedValue({ status: "error", code: "not_found" });
    expect(await deleteRuleAction(IDLE, form({ ruleId: "rB" }))).toEqual({
      status: "error",
      message: AUTOMATION_ERROR_MESSAGES.not_found,
    });
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });

  it("rejects an unknown resolve choice before reaching the server module", async () => {
    const state = await resolveExecutionAction(
      IDLE,
      form({ executionId: "e1", choice: "delete-everything" }),
    );
    expect(state.status).toBe("error");
    expect(mocks.resolveExecution).not.toHaveBeenCalled();
  });
});

describe("messages", () => {
  it("has a non-empty message for every error code, none leaking internals", () => {
    const codes: AutomationErrorCode[] = [
      "no_community",
      "forbidden",
      "not_found",
      "invalid",
      "duplicate_name",
      "limit_reached",
      "channel_unknown",
      "channel_not_sendable",
      "already_resolved",
      "cannot_retry",
      "db_error",
    ];
    expect(Object.keys(AUTOMATION_ERROR_MESSAGES).sort()).toEqual(codes.sort());
    for (const code of codes) {
      expect(AUTOMATION_ERROR_MESSAGES[code].length).toBeGreaterThan(10);
      expect(AUTOMATION_ERROR_MESSAGES[code]).not.toMatch(
        /prisma|sql|postgres/i,
      );
    }
  });
});
