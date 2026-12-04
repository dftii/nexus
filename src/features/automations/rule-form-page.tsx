import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { Button } from "@/components/ui/button";
import { requireUser } from "@/server/auth";
import { getRuleFormPage } from "@/server/automations";
import { MAX_RULES_PER_COMMUNITY } from "@/lib/automations";
import { ruleFormValues } from "./form-values";
import { automationsGate } from "./page-gate";
import { RuleForm } from "./components/rule-form";

/**
 * Body of /automations/new (`ruleId` null) and /automations/[id]/edit. An id
 * that is not a rule of the active community is a plain 404, the same as one
 * that does not exist. Same gate as the list page.
 */
export async function RuleFormPage({ ruleId }: { ruleId: string | null }) {
  const user = await requireUser();
  const data = await getRuleFormPage(user.id, ruleId);
  const blocked = automationsGate(
    data,
    ruleId ? `/automations/${ruleId}/edit` : "/automations/new",
  );
  if (blocked) return blocked;
  if (data?.status !== "ok" || !data.activity) return null;
  if (ruleId && !data.activity.rule) notFound();

  return (
    <div className="mx-auto w-full max-w-2xl space-y-6">
      <div className="space-y-2">
        <Button asChild variant="ghost" size="sm" className="-ml-3">
          <Link href="/automations">
            <ArrowLeft aria-hidden="true" />
            Automations
          </Link>
        </Button>
        <h2 className="text-2xl font-semibold tracking-tight">
          {ruleId ? "Edit rule" : "New rule"}
        </h2>
        <p className="text-sm text-muted-foreground">
          Up to {MAX_RULES_PER_COMMUNITY} rules per community. A rule fires at
          most once per UTC day.
        </p>
      </div>
      <RuleForm
        ruleId={ruleId}
        initial={ruleFormValues(data.activity.rule)}
        channels={data.activity.channels}
      />
    </div>
  );
}
