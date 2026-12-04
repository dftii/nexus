import Link from "next/link";
import { Button } from "@/components/ui/button";
import {
  MODERATION_ACTION_LABELS,
  MODERATION_ACTIONS,
  MODERATION_STATUSES,
} from "@/lib/moderation";
import {
  MAX_SEARCH_LENGTH,
  hasCaseFilters,
  type CaseFilters,
} from "@/lib/moderation-params";

const CONTROL =
  "w-full rounded-md border border-input bg-background px-3 py-2 text-sm shadow-xs focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none";

const STATUS_LABEL = {
  PENDING: "Pending",
  RUNNING: "Applying",
  SUCCEEDED: "Done",
  FAILED: "Failed",
  UNCERTAIN: "Unconfirmed",
} as const;

/** A plain GET form: the URL carries the filters, so any view is shareable. */
export function CaseFiltersForm({ filters }: { filters: CaseFilters }) {
  return (
    <form
      method="get"
      action="/moderation"
      aria-label="Filter cases"
      className="grid gap-3 sm:grid-cols-2 lg:grid-cols-6"
    >
      <div className="space-y-1.5 sm:col-span-2">
        <label htmlFor="f-q" className="text-sm font-medium">
          Member
        </label>
        <input
          id="f-q"
          name="q"
          type="search"
          defaultValue={filters.q ?? ""}
          maxLength={MAX_SEARCH_LENGTH}
          placeholder="Discord user ID or username"
          className={CONTROL}
        />
      </div>
      <div className="space-y-1.5">
        <label htmlFor="f-action" className="text-sm font-medium">
          Action
        </label>
        <select
          id="f-action"
          name="action"
          defaultValue={filters.action ?? ""}
          className={CONTROL}
        >
          <option value="">All</option>
          {MODERATION_ACTIONS.map((a) => (
            <option key={a} value={a}>
              {MODERATION_ACTION_LABELS[a]}
            </option>
          ))}
        </select>
      </div>
      <div className="space-y-1.5">
        <label htmlFor="f-status" className="text-sm font-medium">
          Status
        </label>
        <select
          id="f-status"
          name="status"
          defaultValue={filters.status ?? ""}
          className={CONTROL}
        >
          <option value="">All</option>
          {MODERATION_STATUSES.map((s) => (
            <option key={s} value={s}>
              {STATUS_LABEL[s]}
            </option>
          ))}
        </select>
      </div>
      <div className="space-y-1.5">
        <label htmlFor="f-from" className="text-sm font-medium">
          From (UTC)
        </label>
        <input
          id="f-from"
          name="from"
          type="date"
          defaultValue={filters.from ?? ""}
          className={CONTROL}
        />
      </div>
      <div className="space-y-1.5">
        <label htmlFor="f-to" className="text-sm font-medium">
          To (UTC)
        </label>
        <input
          id="f-to"
          name="to"
          type="date"
          defaultValue={filters.to ?? ""}
          className={CONTROL}
        />
      </div>
      <div className="flex items-center gap-2 sm:col-span-2 lg:col-span-6">
        <Button type="submit" size="sm">
          Apply filters
        </Button>
        {hasCaseFilters(filters) ? (
          <Button asChild variant="ghost" size="sm">
            <Link href="/moderation">Clear filters</Link>
          </Button>
        ) : null}
      </div>
    </form>
  );
}
