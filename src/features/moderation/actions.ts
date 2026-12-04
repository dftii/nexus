"use server";

import { revalidatePath } from "next/cache";
import { requireUser } from "@/server/auth";
import {
  addCorrection,
  createCase,
  resolveCase,
  type ModerationResult,
} from "@/server/moderation";
import { MODERATION_RESULT_MESSAGES } from "./messages";
import type { ActionState, CreateCaseState } from "./types";

/**
 * Server actions of /moderation. The user and the community come from the
 * session; the only ids read from the form are the request id, the target
 * member and a case id, which the server module looks up inside the active
 * community (anything else is "not found").
 */

const text = (data: FormData, key: string) => {
  const value = data.get(key);
  return typeof value === "string" ? value : "";
};

function refresh() {
  revalidatePath("/moderation", "layout");
}

function toState(result: ModerationResult): ActionState {
  if (result.status === "ok") {
    refresh();
    return { status: "ok" };
  }
  return {
    status: "error",
    message: MODERATION_RESULT_MESSAGES[result.code],
    fieldErrors: result.fieldErrors,
  };
}

export async function createCaseAction(
  _previous: CreateCaseState,
  formData: FormData,
): Promise<CreateCaseState> {
  const user = await requireUser();
  const actionType = text(formData, "actionType");
  const requestId = text(formData, "requestId");
  const result = await createCase(user.id, {
    requestId,
    actionType,
    targetDiscordId: text(formData, "targetDiscordId"),
    reason: text(formData, "reason"),
    ...(actionType === "TIMEOUT"
      ? { durationSeconds: text(formData, "durationSeconds") }
      : {}),
  });
  if (result.status === "ok") {
    refresh();
    return { status: "ok", caseId: result.caseId, requestId };
  }
  return {
    status: "error",
    message: MODERATION_RESULT_MESSAGES[result.code],
    fieldErrors: result.fieldErrors ?? {},
  };
}

/** `choice` = "applied" | "not_applied". */
export async function resolveCaseAction(
  _previous: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const user = await requireUser();
  const choice = text(formData, "choice");
  if (choice !== "applied" && choice !== "not_applied") {
    return { status: "error", message: MODERATION_RESULT_MESSAGES.not_found };
  }
  return toState(await resolveCase(user.id, text(formData, "caseId"), choice));
}

export async function correctCaseAction(
  _previous: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const user = await requireUser();
  return toState(
    await addCorrection(
      user.id,
      text(formData, "caseId"),
      text(formData, "note"),
    ),
  );
}
