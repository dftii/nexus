"use client";

import { useActionState } from "react";
import { Loader2, TriangleAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import { resolveCaseAction } from "../actions";
import { initialActionState } from "../types";

/** A moderator's decision on an unconfirmed action: it was applied, or it was not. */
export function ResolveCase({ caseId }: { caseId: string }) {
  const [state, resolve, pending] = useActionState(
    resolveCaseAction,
    initialActionState,
  );
  return (
    <div className="space-y-1.5">
      <p className="text-sm text-muted-foreground">
        Discord did not confirm this action. Check the member in Discord, then
        record what you found. NEXUS never re-runs it for you.
      </p>
      <form action={resolve} className="flex flex-wrap gap-2">
        <input type="hidden" name="caseId" value={caseId} />
        <Button
          type="submit"
          name="choice"
          value="applied"
          variant="outline"
          size="sm"
          disabled={pending}
        >
          {pending ? (
            <Loader2 aria-hidden="true" className="animate-spin" />
          ) : null}
          It was applied
        </Button>
        <Button
          type="submit"
          name="choice"
          value="not_applied"
          variant="outline"
          size="sm"
          disabled={pending}
        >
          It was not applied
        </Button>
      </form>
      {state.status === "error" ? (
        <p
          role="alert"
          className="flex items-start gap-1.5 text-xs text-destructive"
        >
          <TriangleAlert
            aria-hidden="true"
            className="mt-0.5 size-3.5 shrink-0"
          />
          {state.message}
        </p>
      ) : null}
    </div>
  );
}
