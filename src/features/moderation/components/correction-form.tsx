"use client";

import {
  startTransition,
  useActionState,
  useState,
  type FormEvent,
} from "react";
import { Loader2, TriangleAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import { REASON_MAX } from "@/lib/moderation";
import { correctCaseAction } from "../actions";
import { initialActionState } from "../types";

/**
 * Adds a correction note to the case's audit trail. The case itself is never
 * edited. The parent remounts it (new `key`) after each saved note.
 */
export function CorrectionForm({ caseId }: { caseId: string }) {
  const [note, setNote] = useState("");
  const [state, formAction, pending] = useActionState(
    correctCaseAction,
    initialActionState,
  );
  const error =
    state.status === "error"
      ? (state.fieldErrors?.note ?? state.message)
      : null;

  // A plain submit handler (not a form action) keeps what the user typed on error.
  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData();
    data.set("caseId", caseId);
    data.set("note", note);
    startTransition(() => formAction(data));
  }

  return (
    <form onSubmit={onSubmit} noValidate className="space-y-2">
      <label htmlFor="correction-note" className="text-sm font-medium">
        Add a correction note
      </label>
      <textarea
        id="correction-note"
        rows={3}
        maxLength={REASON_MAX}
        value={note}
        onChange={(e) => setNote(e.target.value)}
        disabled={pending}
        className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm shadow-xs focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none disabled:opacity-50"
      />
      <p className="text-xs text-muted-foreground">
        Cases are never edited or deleted. A note is added to the audit trail
        below.
      </p>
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
      <Button type="submit" size="sm" disabled={pending} aria-busy={pending}>
        {pending ? (
          <Loader2 aria-hidden="true" className="animate-spin" />
        ) : null}
        Add note
      </Button>
    </form>
  );
}
