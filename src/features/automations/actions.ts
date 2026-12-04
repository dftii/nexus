"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireUser } from "@/server/auth";
import {
  deleteRule,
  resolveExecution,
  saveRule,
  setRuleEnabled,
  type AutomationResult,
} from "@/server/automations";
import { toRuleInput, type RuleFormValues } from "./form-values";
import { AUTOMATION_ERROR_MESSAGES } from "./messages";
import type { ActionState, RuleFormState } from "./types";

/**
 * Server actions of /automations. The user and the community come from the
 * session; the only ids read from the form are a rule or execution id, which
 * the server module looks up inside the active community (anything else is
 * "not found"). Every action is a form action for `useActionState`.
 */

const text = (data: FormData, key: string) => {
  const value = data.get(key);
  return typeof value === "string" ? value : "";
};

function refresh() {
  revalidatePath("/automations", "layout");
}

function toState(result: AutomationResult): ActionState {
  if (result.status === "ok") {
    refresh();
    return { status: "ok" };
  }
  return { status: "error", message: AUTOMATION_ERROR_MESSAGES[result.code] };
}

/** Create (no `ruleId`) or update a rule; on success go back to the list. */
export async function saveRuleAction(
  _previous: RuleFormState,
  formData: FormData,
): Promise<RuleFormState> {
  const user = await requireUser();
  const values: RuleFormValues = {
    name: text(formData, "name"),
    enabled: formData.get("enabled") === "on",
    threshold: text(formData, "threshold"),
    triggerChannelId: text(formData, "triggerChannelId"),
    actionChannelId: text(formData, "actionChannelId"),
    content: text(formData, "content"),
  };
  const result = await saveRule(
    user.id,
    text(formData, "ruleId") || null,
    toRuleInput(values),
  );
  if (result.status === "ok") {
    refresh();
    redirect("/automations");
  }
  return {
    status: "error",
    code: result.code,
    message: AUTOMATION_ERROR_MESSAGES[result.code],
    fieldErrors: result.fieldErrors ?? {},
  };
}

/** Pause or resume a rule (`enabled` = "true" | "false" is the new state). */
export async function toggleRuleAction(
  _previous: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const user = await requireUser();
  return toState(
    await setRuleEnabled(
      user.id,
      text(formData, "ruleId"),
      text(formData, "enabled") === "true",
    ),
  );
}

export async function deleteRuleAction(
  _previous: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const user = await requireUser();
  return toState(await deleteRule(user.id, text(formData, "ruleId")));
}

/** `choice` = "sent" (it did arrive) | "retry" (let the bot try again). */
export async function resolveExecutionAction(
  _previous: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const user = await requireUser();
  const choice = text(formData, "choice");
  if (choice !== "sent" && choice !== "retry") {
    return { status: "error", message: AUTOMATION_ERROR_MESSAGES.not_found };
  }
  return toState(
    await resolveExecution(user.id, text(formData, "executionId"), choice),
  );
}
