import Link from "next/link";
import { ArrowLeft, Lock, ScrollText } from "lucide-react";
import { EmptyState } from "@/components/common/empty-state";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { CommunityHeader } from "@/features/communities/components/community-header";
import { auditHref, type AuditFilters } from "@/lib/audit-params";
import type { AuditPageResult } from "@/server/audit/context";
import { AuditFilterForm } from "./audit-filters";
import { AuditTable } from "./audit-table";

const BackToModeration = () => (
  <Button asChild variant="outline" size="sm">
    <Link href="/moderation">
      <ArrowLeft aria-hidden="true" />
      Back to Moderation
    </Link>
  </Button>
);

function Pagination({
  filters,
  hasNextPage,
}: {
  filters: AuditFilters;
  hasNextPage: boolean;
}) {
  if (filters.page === 1 && !hasNextPage) return null;
  return (
    <nav
      aria-label="Pagination"
      className="mt-4 flex items-center justify-between gap-2"
    >
      {filters.page > 1 ? (
        <Button asChild variant="outline" size="sm">
          <Link href={auditHref(filters, filters.page - 1)}>Previous page</Link>
        </Button>
      ) : (
        <span />
      )}
      <span className="text-sm text-muted-foreground">Page {filters.page}</span>
      {hasNextPage ? (
        <Button asChild variant="outline" size="sm">
          <Link href={auditHref(filters, filters.page + 1)}>Next page</Link>
        </Button>
      ) : (
        <span />
      )}
    </nav>
  );
}

/** /moderation/audit for a community the viewer may see (not the error state). */
export function AuditView({
  data,
  filters,
}: {
  data: Exclude<AuditPageResult, { status: "error" }>;
  filters: AuditFilters;
}) {
  const header = <CommunityHeader community={data.community} />;
  if (data.status === "denied") {
    return (
      <div className="mx-auto w-full max-w-4xl space-y-6">
        {header}
        <EmptyState
          icon={Lock}
          title="The audit trail is for owners, administrators and moderators"
          description="Ask an owner or administrator of this community if you need to see it. You can still use the rest of NEXUS."
          action={
            <Button asChild variant="outline">
              <Link href="/">
                <ArrowLeft aria-hidden="true" />
                Back to Overview
              </Link>
            </Button>
          }
        />
      </div>
    );
  }

  const filtered = Boolean(
    filters.action ||
    filters.actor ||
    filters.entityType ||
    filters.from ||
    filters.to,
  );
  return (
    <div className="mx-auto w-full max-w-6xl space-y-6">
      {header}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h3 className="text-lg font-semibold tracking-tight">Audit trail</h3>
        <BackToModeration />
      </div>
      <Card role="region" aria-labelledby="audit-note-heading">
        <CardHeader>
          <CardTitle id="audit-note-heading">What this record is</CardTitle>
          <CardDescription>
            This is NEXUS&apos;s own record of what people did in NEXUS and what
            the NEXUS bot did for them. It is not Discord&apos;s server Audit
            Log, and actions taken directly in Discord are not included. Events
            cannot be edited or deleted.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <AuditFilterForm filters={filters} />
        </CardContent>
      </Card>
      {data.rows.length === 0 ? (
        <EmptyState
          icon={ScrollText}
          title={
            filters.page > 1
              ? "No events on this page"
              : filtered
                ? "No events match these filters"
                : "Nothing has been recorded yet"
          }
          description={
            filters.page > 1
              ? "This page is past the end of the trail."
              : filtered
                ? "Try a wider date range or clear the filters."
                : "Events appear here when someone changes XP settings, automations or moderation, or when a community is connected."
          }
          action={
            filters.page > 1 || filtered ? (
              <Button asChild variant="outline">
                <Link href={auditHref({ ...filters, page: 1 })}>
                  Back to page 1
                </Link>
              </Button>
            ) : undefined
          }
        />
      ) : (
        <Card>
          <CardContent>
            <AuditTable rows={data.rows} />
            <Pagination filters={filters} hasNextPage={data.hasNextPage} />
          </CardContent>
        </Card>
      )}
    </div>
  );
}
