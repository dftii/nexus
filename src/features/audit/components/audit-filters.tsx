import Link from "next/link";
import { Button } from "@/components/ui/button";
import { AUDIT_ACTIONS, type AuditAction } from "@/lib/audit";
import {
  AUDIT_ACTOR_TYPES,
  AUDIT_ENTITY_TYPES,
  auditHref,
  type AuditFilters,
} from "@/lib/audit-params";

const CONTROL =
  "w-full rounded-md border border-input bg-background px-3 py-2 text-sm shadow-xs focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none";

function Field({
  id,
  label,
  children,
}: {
  id: string;
  label: string;
  children: React.ReactNode;
}) {
  return (
    <div className="space-y-1">
      <label htmlFor={id} className="text-sm font-medium">
        {label}
      </label>
      {children}
    </div>
  );
}

/** Plain GET form: filters live in the URL, so every view can be linked. */
export function AuditFilterForm({ filters }: { filters: AuditFilters }) {
  const active =
    filters.action ||
    filters.actor ||
    filters.entityType ||
    filters.from ||
    filters.to;
  return (
    <form
      method="get"
      action="/moderation/audit"
      aria-label="Filter the audit trail"
      className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5"
    >
      <Field id="audit-action" label="Action">
        <select
          id="audit-action"
          name="action"
          defaultValue={filters.action ?? ""}
          className={CONTROL}
        >
          <option value="">All actions</option>
          {(Object.keys(AUDIT_ACTIONS) as AuditAction[]).map((key) => (
            <option key={key} value={key}>
              {AUDIT_ACTIONS[key]}
            </option>
          ))}
        </select>
      </Field>
      <Field id="audit-actor" label="Done by">
        <select
          id="audit-actor"
          name="actor"
          defaultValue={filters.actor ?? ""}
          className={CONTROL}
        >
          <option value="">Anyone</option>
          {Object.entries(AUDIT_ACTOR_TYPES).map(([key, label]) => (
            <option key={key} value={key}>
              {label}
            </option>
          ))}
        </select>
      </Field>
      <Field id="audit-entity" label="About">
        <select
          id="audit-entity"
          name="entity"
          defaultValue={filters.entityType ?? ""}
          className={CONTROL}
        >
          <option value="">Anything</option>
          {Object.entries(AUDIT_ENTITY_TYPES).map(([key, label]) => (
            <option key={key} value={key}>
              {label}
            </option>
          ))}
        </select>
      </Field>
      <Field id="audit-from" label="From (UTC day)">
        <input
          id="audit-from"
          name="from"
          type="date"
          defaultValue={filters.from ?? ""}
          className={CONTROL}
        />
      </Field>
      <Field id="audit-to" label="To (UTC day)">
        <input
          id="audit-to"
          name="to"
          type="date"
          defaultValue={filters.to ?? ""}
          className={CONTROL}
        />
      </Field>
      <div className="flex items-center gap-2 sm:col-span-2 lg:col-span-5">
        <Button type="submit" size="sm">
          Apply filters
        </Button>
        {active ? (
          <Button asChild variant="outline" size="sm">
            <Link
              href={auditHref({
                ...filters,
                action: null,
                actor: null,
                entityType: null,
                from: null,
                to: null,
              })}
            >
              Clear filters
            </Link>
          </Button>
        ) : null}
      </div>
    </form>
  );
}
