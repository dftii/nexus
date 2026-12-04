import type { ModerationErrorKind } from "@/server/moderation";

/** User-facing text for each error kind; never carries internals. */
export const MODERATION_RESULT_MESSAGES: Record<ModerationErrorKind, string> = {
  no_community: "Pick a community first, then try again.",
  forbidden:
    "Only the owner or an administrator of this community can do this.",
  not_found: "That case no longer exists. Refresh the page.",
  invalid: "Some fields need attention. Check the messages below.",
  in_progress:
    "A request for this member is already in progress. Wait for it to finish, then try again.",
  already_resolved: "This case was already resolved.",
  db_error:
    "We couldn't save that. Nothing was changed; try again in a moment.",
};
