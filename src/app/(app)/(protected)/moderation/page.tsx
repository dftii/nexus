import { navMetadata } from "@/config/navigation";
import { ModerationView } from "@/features/moderation/components/moderation-view";
import { moderationGate } from "@/features/moderation/page-gate";
import { moderationHref, parseCaseFilters } from "@/lib/moderation-params";
import { requireUser } from "@/server/auth";
import { getModerationPage } from "@/server/moderation";

export const metadata = navMetadata("/moderation");

/**
 * Moderation overview and case list of the user's active community. The
 * community is never read from the URL; only the filters are, validated
 * (invalid = default). Owners, administrators and moderators get past the gate.
 */
export default async function ModerationPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, unknown>>;
}) {
  const user = await requireUser();
  const filters = parseCaseFilters(await searchParams);
  const now = new Date();
  const data = await getModerationPage(user.id, filters, now);
  const blocked = moderationGate(data, moderationHref(filters));
  if (blocked) return blocked;
  if (data?.status !== "ok" || !data.activity) return null;

  return (
    <ModerationView
      community={data.community}
      bot={data.bot}
      data={data.activity}
      now={now}
    />
  );
}
