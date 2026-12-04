import type { EngagementErrorCode } from "@/server/engagement";

/** State of the settings form (`useActionState`). */
export type SettingsFormState =
  | { status: "idle" }
  | { status: "ok" }
  | {
      status: "error";
      code: EngagementErrorCode;
      message: string;
      /** Field name (`xpPerMessage`, ...) to message. */
      fieldErrors: Record<string, string>;
    };

export const initialSettingsFormState: SettingsFormState = { status: "idle" };

/** User-facing text for each error code; never carries internals. */
export const ENGAGEMENT_ERROR_MESSAGES: Record<EngagementErrorCode, string> = {
  no_community: "Pick a community first, then try again.",
  forbidden:
    "Only the owner or an administrator of this community can change XP settings.",
  invalid: "Some fields need attention. Check the messages below.",
  db_error:
    "We couldn't save that. Nothing was changed; try again in a moment.",
};
