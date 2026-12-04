import Link from "next/link";
import { ShieldCheck } from "lucide-react";
import { EmptyState } from "@/components/common/empty-state";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { formatDateTimeUtc } from "@/lib/format";
import {
  hasCaseFilters,
  moderationHref,
  type CaseFilters,
} from "@/lib/moderation-params";
import type { CaseView } from "@/server/moderation";
import {
  CaseStatusBadge,
  caseNote,
  caseTitle,
  memberLabel,
} from "./case-status";

export function CaseRow({ c }: { c: CaseView }) {
  const note = caseNote(c);
  return (
    <li className="space-y-1 py-3 first:pt-0 last:pb-0">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <Link
          href={`/moderation/cases/${c.id}`}
          className="font-medium underline-offset-4 hover:underline"
        >
          {caseTitle(c)} · {memberLabel(c)}
        </Link>
        <CaseStatusBadge status={c.status} />
      </div>
      <p className="text-xs text-muted-foreground">
        By {c.moderatorName} · {formatDateTimeUtc(c.createdAt)} UTC
      </p>
      <p className="text-sm">{c.reason}</p>
      {note ? <p className="text-xs text-muted-foreground">{note}</p> : null}
    </li>
  );
}

export function CaseList({
  cases,
  filters,
  total,
  hasNextPage,
}: {
  cases: readonly CaseView[];
  filters: CaseFilters;
  total: number;
  hasNextPage: boolean;
}) {
  if (cases.length === 0) {
    const filtered = hasCaseFilters(filters);
    return (
      <EmptyState
        icon={ShieldCheck}
        title={
          filters.page > 1
            ? "No cases on this page"
            : filtered
              ? "No cases match these filters"
              : "No cases yet"
        }
        description={
          filters.page > 1
            ? "This page is past the end of the list."
            : filtered
              ? "Try a different member, status or date range."
              : "Warnings, timeouts and removals created here appear in this list."
        }
        action={
          filters.page > 1 || filtered ? (
            <Button asChild variant="outline">
              <Link
                href={
                  filters.page > 1
                    ? moderationHref(filters, { page: 1 })
                    : "/moderation"
                }
              >
                {filters.page > 1 ? "Back to page 1" : "Show all cases"}
              </Link>
            </Button>
          ) : undefined
        }
      />
    );
  }
  return (
    <Card>
      <CardContent>
        <p className="mb-3 text-sm text-muted-foreground">
          {total} {total === 1 ? "case" : "cases"}, newest first.
        </p>
        <ul className="divide-y">
          {cases.map((c) => (
            <CaseRow key={c.id} c={c} />
          ))}
        </ul>
        {filters.page > 1 || hasNextPage ? (
          <nav
            aria-label="Pagination"
            className="mt-4 flex items-center justify-between gap-2"
          >
            {filters.page > 1 ? (
              <Button asChild variant="outline" size="sm">
                <Link
                  href={moderationHref(filters, { page: filters.page - 1 })}
                >
                  Previous page
                </Link>
              </Button>
            ) : (
              <span />
            )}
            <span className="text-sm text-muted-foreground">
              Page {filters.page}
            </span>
            {hasNextPage ? (
              <Button asChild variant="outline" size="sm">
                <Link
                  href={moderationHref(filters, { page: filters.page + 1 })}
                >
                  Next page
                </Link>
              </Button>
            ) : (
              <span />
            )}
          </nav>
        ) : null}
      </CardContent>
    </Card>
  );
}
