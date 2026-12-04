import Link from "next/link";
import { auditActionLabel } from "@/lib/audit";
import { AUDIT_ENTITY_TYPES } from "@/lib/audit-params";
import type { AuditRow } from "@/server/audit/queries";

/** `2026-12-04 21:05:09 UTC`: fixed format so server and client agree. */
const utc = (d: Date) =>
  `${d.toISOString().slice(0, 19).replace("T", " ")} UTC`;

function Actor({ row }: { row: AuditRow }) {
  if (row.actorType === "BOT") {
    return <span className="font-medium">NEXUS bot</span>;
  }
  return (
    <>
      <span className="font-medium">{row.actorName ?? "Unknown user"}</span>
      {row.actorDiscordId ? (
        <span className="block font-mono text-xs text-muted-foreground">
          {row.actorDiscordId}
        </span>
      ) : null}
    </>
  );
}

function Entity({ row }: { row: AuditRow }) {
  const label =
    (AUDIT_ENTITY_TYPES as Record<string, string>)[row.entityType] ??
    row.entityType;
  return (
    <>
      <span>{label}</span>
      <span className="block font-mono text-xs break-all text-muted-foreground">
        {row.entityType === "moderation_case" ? (
          <Link
            href={`/moderation/cases/${encodeURIComponent(row.entityId)}`}
            className="underline underline-offset-2"
          >
            {row.entityId}
          </Link>
        ) : (
          row.entityId
        )}
      </span>
    </>
  );
}

/** One audit page. Every value is rendered as text, never as HTML. */
export function AuditTable({ rows }: { rows: readonly AuditRow[] }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <caption className="sr-only">NEXUS audit events, newest first</caption>
        <thead>
          <tr className="border-b text-left text-muted-foreground">
            <th scope="col" className="py-2 pr-4 font-medium">
              Time (UTC)
            </th>
            <th scope="col" className="px-4 py-2 font-medium">
              Done by
            </th>
            <th scope="col" className="px-4 py-2 font-medium">
              Action
            </th>
            <th scope="col" className="px-4 py-2 font-medium">
              About
            </th>
            <th scope="col" className="py-2 pl-4 font-medium">
              Details
            </th>
          </tr>
        </thead>
        <tbody className="divide-y align-top">
          {rows.map((row) => (
            <tr key={row.id}>
              <td className="py-2 pr-4 whitespace-nowrap tabular-nums">
                <time dateTime={row.createdAt.toISOString()}>
                  {utc(row.createdAt)}
                </time>
              </td>
              <td className="px-4 py-2">
                <Actor row={row} />
              </td>
              <td className="px-4 py-2">{auditActionLabel(row.action)}</td>
              <td className="px-4 py-2">
                <Entity row={row} />
              </td>
              <td className="py-2 pl-4">
                {row.metadata.length === 0 ? (
                  <span className="text-muted-foreground">None</span>
                ) : (
                  <dl className="space-y-0.5 text-xs">
                    {row.metadata.map(({ key, value }) => (
                      <div key={key} className="flex gap-1">
                        <dt className="text-muted-foreground">{key}:</dt>
                        <dd className="break-all">{value}</dd>
                      </div>
                    ))}
                  </dl>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
