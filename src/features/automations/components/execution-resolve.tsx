"use client";

import { useActionState } from "react";
import { Loader2, TriangleAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import { resolveExecutionAction } from "../actions";
import { initialActionState } from "../types";

/**
 * The administrator's decision on an unconfirmed send: it did arrive, or let
 * the bot try again (offered only while a retry is still possible).
 */
export function ExecutionResolve({
  executionId,
  canRetry,
}: {
  executionId: string;
  canRetry: boolean;
}) {
  const [state, resolve, pending] = useActionState(
    resolveExecutionAction,
    initialActionState,
  );

  return (
    <div className="space-y-1.5">
      <p className="text-xs text-muted-foreground">
        Check the channel in Discord, then decide.
      </p>
      <form action={resolve} className="flex flex-wrap gap-2">
        <input type="hidden" name="executionId" value={executionId} />
        <Button
          type="submit"
          name="choice"
          value="sent"
          variant="outline"
          size="sm"
          disabled={pending}
        >
          {pending ? (
            <Loader2 aria-hidden="true" className="animate-spin" />
          ) : null}
          It was sent
        </Button>
        {canRetry ? (
          <Button
            type="submit"
            name="choice"
            value="retry"
            variant="outline"
            size="sm"
            disabled={pending}
          >
            Allow a retry
          </Button>
        ) : null}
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
