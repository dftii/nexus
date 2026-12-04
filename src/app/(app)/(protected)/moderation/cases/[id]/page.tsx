import { navMetadata } from "@/config/navigation";
import { CaseDetailView } from "@/features/moderation/components/case-detail-view";
import { moderationGate } from "@/features/moderation/page-gate";
import { requireUser } from "@/server/auth";
import { getCaseDetailPage } from "@/server/moderation";

export const metadata = navMetadata("/moderation");

/**
 * One moderation case. The case is looked up inside the user's active
 * community, so an id from another community is simply "not found".
 */
export default async function CasePage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const user = await requireUser();
  const { id } = await params;
  const now = new Date();
  const data = await getCaseDetailPage(user.id, id, now);
  const blocked = moderationGate(
    data,
    `/moderation/cases/${encodeURIComponent(id)}`,
  );
  if (blocked) return blocked;
  if (data?.status !== "ok" || !data.activity) return null;

  return (
    <CaseDetailView
      community={data.community}
      bot={data.bot}
      data={data.activity}
      now={now}
    />
  );
}
