"use server";

import { revalidatePath } from "next/cache";
import { requireUser } from "@/server/auth";
import { saveEngagementSettings } from "@/server/engagement";
import { ENGAGEMENT_ERROR_MESSAGES, type SettingsFormState } from "./types";

const text = (data: FormData, key: string) => {
  const value = data.get(key);
  return typeof value === "string" ? value : "";
};

/**
 * Server action of the XP settings form. The user and the community come from
 * the session; the form only carries the four settings, which the server
 * module validates again.
 */
export async function saveSettingsAction(
  _previous: SettingsFormState,
  formData: FormData,
): Promise<SettingsFormState> {
  const user = await requireUser();
  const result = await saveEngagementSettings(user.id, {
    enabled: formData.get("enabled") === "on",
    xpPerMessage: text(formData, "xpPerMessage"),
    cooldownSeconds: text(formData, "cooldownSeconds"),
    dailyXpCap: text(formData, "dailyXpCap"),
  });
  if (result.status === "ok") {
    revalidatePath("/leaderboard");
    return { status: "ok" };
  }
  return {
    status: "error",
    code: result.code,
    message: ENGAGEMENT_ERROR_MESSAGES[result.code],
    fieldErrors: result.fieldErrors ?? {},
  };
}
