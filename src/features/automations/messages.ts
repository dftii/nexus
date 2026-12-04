import type { AutomationErrorCode } from "@/server/automations";

/** User-facing text for each error code; never carries internals. */
export const AUTOMATION_ERROR_MESSAGES: Record<AutomationErrorCode, string> = {
  no_community: "Pick a community first, then try again.",
  forbidden:
    "Only the owner or an administrator of this community can manage automations.",
  not_found: "That rule or execution no longer exists. Refresh the page.",
  invalid: "Some fields need attention. Check the messages below.",
  duplicate_name: "A rule with this name already exists. Pick another name.",
  limit_reached:
    "This community already has the maximum number of rules. Delete one first.",
  channel_unknown:
    "A selected channel is not known to NEXUS (it may have been deleted). Pick one from the list.",
  channel_not_sendable:
    "The bot can only post in text or announcement channels. Pick another channel.",
  already_resolved: "This execution was already resolved.",
  cannot_retry:
    "A retry is no longer possible: the rule only fires once per UTC day and its attempts are used up.",
  db_error:
    "We couldn't save that. Nothing was changed; try again in a moment.",
};
