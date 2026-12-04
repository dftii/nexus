import { redirect } from "next/navigation";
import { AuditView } from "@/features/audit/components/audit-view";
import { OverviewUnavailable } from "@/features/communities/components/overview-unavailable";
import { auditHref, parseAuditParams } from "@/lib/audit-params";
import { getAuditPage } from "@/server/audit/context";
import { requireUser } from "@/server/auth";

export const metadata = { title: "Audit trail" };

/**
 * NEXUS's own audit trail for the user's active community (OWNER, ADMIN and
 * MODERATOR only). The community is never read from the URL; the filters are,
 * validated (anything invalid means "no filter").
 */
export default async function AuditPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, unknown>>;
}) {
  const user = await requireUser();
  const filters = parseAuditParams(await searchParams);
  const data = await getAuditPage(user.id, filters);
  if (!data) redirect("/onboarding");
  if (data.status === "error") {
    return (
      <OverviewUnavailable
        community={data.community}
        href={auditHref(filters)}
      />
    );
  }
  return <AuditView data={data} filters={filters} />;
}
