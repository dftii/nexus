"use client";

import { useActionState, useState } from "react";
import Link from "next/link";
import {
  Loader2,
  Pause,
  Pencil,
  Play,
  Trash2,
  TriangleAlert,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { deleteRuleAction, toggleRuleAction } from "../actions";
import { initialActionState } from "../types";

/**
 * Edit / pause / delete for one rule. Delete asks twice: the first click only
 * reveals the confirmation, which says what is lost. Errors show inline.
 */
export function RuleControls({
  ruleId,
  ruleName,
  enabled,
}: {
  ruleId: string;
  ruleName: string;
  enabled: boolean;
}) {
  const [toggleState, toggle, toggling] = useActionState(
    toggleRuleAction,
    initialActionState,
  );
  const [deleteState, remove, deleting] = useActionState(
    deleteRuleAction,
    initialActionState,
  );
  const [confirming, setConfirming] = useState(false);
  const error =
    toggleState.status === "error"
      ? toggleState.message
      : deleteState.status === "error"
        ? deleteState.message
        : null;

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <Button asChild variant="outline" size="sm">
          <Link href={`/automations/${ruleId}/edit`}>
            <Pencil aria-hidden="true" />
            Edit <span className="sr-only">{ruleName}</span>
          </Link>
        </Button>

        <form action={toggle}>
          <input type="hidden" name="ruleId" value={ruleId} />
          <input type="hidden" name="enabled" value={String(!enabled)} />
          <Button type="submit" variant="outline" size="sm" disabled={toggling}>
            {toggling ? (
              <Loader2 aria-hidden="true" className="animate-spin" />
            ) : enabled ? (
              <Pause aria-hidden="true" />
            ) : (
              <Play aria-hidden="true" />
            )}
            {enabled ? "Pause " : "Resume "}
            <span className="sr-only">{ruleName}</span>
          </Button>
        </form>

        {confirming ? (
          <form
            action={remove}
            className="flex flex-wrap items-center gap-2"
            role="group"
            aria-label={`Confirm deleting ${ruleName}`}
          >
            <input type="hidden" name="ruleId" value={ruleId} />
            <span className="text-sm">
              Delete this rule and its execution history?
            </span>
            <Button
              type="submit"
              variant="destructive"
              size="sm"
              disabled={deleting}
            >
              {deleting ? (
                <Loader2 aria-hidden="true" className="animate-spin" />
              ) : (
                <Trash2 aria-hidden="true" />
              )}
              Yes, delete
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => setConfirming(false)}
              disabled={deleting}
            >
              Cancel
            </Button>
          </form>
        ) : (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => setConfirming(true)}
          >
            <Trash2 aria-hidden="true" />
            Delete <span className="sr-only">{ruleName}</span>
          </Button>
        )}
      </div>

      {error ? (
        <p
          role="alert"
          className="flex items-start gap-1.5 text-xs text-destructive"
        >
          <TriangleAlert
            aria-hidden="true"
            className="mt-0.5 size-3.5 shrink-0"
          />
          {error}
        </p>
      ) : null}
    </div>
  );
}
