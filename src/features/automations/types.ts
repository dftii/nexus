import type { AutomationErrorCode } from "@/server/automations";

/** State of the create/edit form (`useActionState`). Success redirects. */
export type RuleFormState =
  | { status: "idle" }
  | {
      status: "error";
      code: AutomationErrorCode;
      message: string;
      /** Dotted path ("trigger.threshold") to message. */
      fieldErrors: Record<string, string>;
    };

/** State of the one-click actions (toggle, delete, resolve). */
export type ActionState =
  { status: "idle" } | { status: "ok" } | { status: "error"; message: string };

export const initialRuleFormState: RuleFormState = { status: "idle" };
export const initialActionState: ActionState = { status: "idle" };
