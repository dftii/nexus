import Link from "next/link";
import { Button } from "@/components/ui/button";

/** Cases / Audit trail switch shared by the moderation pages. */
export function ModerationTabs({ current }: { current: "cases" | "audit" }) {
  return (
    <nav aria-label="Moderation sections" className="flex flex-wrap gap-2">
      {(
        [
          ["cases", "Cases", "/moderation"],
          ["audit", "Audit trail", "/moderation/audit"],
        ] as const
      ).map(([key, label, href]) => (
        <Button
          key={key}
          asChild
          size="sm"
          variant={key === current ? "default" : "outline"}
        >
          <Link href={href} aria-current={key === current ? "page" : undefined}>
            {label}
          </Link>
        </Button>
      ))}
    </nav>
  );
}
