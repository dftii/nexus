import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  requireUser: vi.fn(),
  saveEngagementSettings: vi.fn(),
  revalidatePath: vi.fn(),
}));
vi.mock("next/cache", () => ({ revalidatePath: mocks.revalidatePath }));
vi.mock("@/server/auth", () => ({ requireUser: mocks.requireUser }));
vi.mock("@/server/engagement", () => ({
  saveEngagementSettings: mocks.saveEngagementSettings,
}));

import { saveSettingsAction } from "@/features/leaderboard/actions";
import { ENGAGEMENT_ERROR_MESSAGES } from "@/features/leaderboard/types";

const form = (entries: Record<string, string>) => {
  const data = new FormData();
  for (const [k, v] of Object.entries(entries)) data.set(k, v);
  return data;
};

beforeEach(() => {
  for (const m of Object.values(mocks)) m.mockReset();
  mocks.requireUser.mockResolvedValue({ id: "user_1" });
  mocks.saveEngagementSettings.mockResolvedValue({ status: "ok" });
});

describe("saveSettingsAction", () => {
  it("passes only the session user and the four settings, then revalidates", async () => {
    const state = await saveSettingsAction(
      { status: "idle" },
      form({
        enabled: "on",
        xpPerMessage: "15",
        cooldownSeconds: "30",
        dailyXpCap: "300",
        communityId: "someone-elses",
      }),
    );
    expect(state).toEqual({ status: "ok" });
    expect(mocks.saveEngagementSettings).toHaveBeenCalledWith("user_1", {
      enabled: true,
      xpPerMessage: "15",
      cooldownSeconds: "30",
      dailyXpCap: "300",
    });
    expect(mocks.revalidatePath).toHaveBeenCalledWith("/leaderboard");
  });

  it("treats a missing checkbox as disabled", async () => {
    await saveSettingsAction({ status: "idle" }, form({ xpPerMessage: "1" }));
    expect(mocks.saveEngagementSettings.mock.calls[0]![1]).toMatchObject({
      enabled: false,
      xpPerMessage: "1",
      cooldownSeconds: "",
    });
  });

  it.each(["no_community", "forbidden", "invalid", "db_error"] as const)(
    "turns %s into a safe message and keeps field errors",
    async (code) => {
      mocks.saveEngagementSettings.mockResolvedValue({
        status: "error",
        code,
        fieldErrors: { dailyXpCap: "At most 5000" },
      });
      const state = await saveSettingsAction({ status: "idle" }, form({}));
      expect(state).toEqual({
        status: "error",
        code,
        message: ENGAGEMENT_ERROR_MESSAGES[code],
        fieldErrors: { dailyXpCap: "At most 5000" },
      });
      expect(mocks.revalidatePath).not.toHaveBeenCalled();
    },
  );
});
