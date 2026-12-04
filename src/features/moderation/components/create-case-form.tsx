"use client";

import Link from "next/link";
import {
  startTransition,
  useActionState,
  useId,
  useState,
  type FormEvent,
} from "react";
import { CheckCircle2, Loader2, TriangleAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  MODERATION_ACTION_LABELS,
  MODERATION_ACTIONS,
  MODERATION_REQUEST_TTL_MS,
  REASON_MAX,
  TIMEOUT_MAX_SECONDS,
  TIMEOUT_MIN_SECONDS,
  TIMEOUT_PRESETS,
  formatDuration,
  moderationRequestSchema,
  sanitizeReason,
  type ModerationAction,
} from "@/lib/moderation";
import { createCaseAction } from "../actions";
import { initialCreateCaseState } from "../types";

const CONTROL =
  "w-full rounded-md border border-input bg-background px-3 py-2 text-sm shadow-xs focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none disabled:opacity-50 aria-invalid:border-destructive";

const SUBMIT_LABEL: Record<ModerationAction, string> = {
  WARN: "Create warning",
  TIMEOUT: "Review timeout",
  TIMEOUT_REMOVE: "Review removal",
};

const EMPTY = {
  actionType: "WARN" as ModerationAction,
  targetDiscordId: "",
  reason: "",
  preset: String(TIMEOUT_PRESETS[3].seconds),
  custom: "",
};

/**
 * OWNER / ADMIN form to queue a warning, timeout or timeout removal. Timeouts
 * and removals need a second, explicit confirmation that repeats target,
 * duration, reason and community. The form never sends a community id: the
 * server reads it from the session. The same schema validates here and there.
 */
export function CreateCaseForm({
  communityName,
  botOffline,
}: {
  communityName: string;
  botOffline: boolean;
}) {
  const id = useId();
  const [values, setValues] = useState(EMPTY);
  const [requestId, setRequestId] = useState(() => crypto.randomUUID());
  const [confirming, setConfirming] = useState(false);
  const [clientErrors, setClientErrors] = useState<Record<string, string>>({});
  const [state, formAction, pending] = useActionState(
    createCaseAction,
    initialCreateCaseState,
  );

  const isTimeout = values.actionType === "TIMEOUT";
  const durationSeconds =
    values.preset === "custom" ? values.custom : values.preset;
  const needsConfirm = values.actionType !== "WARN";
  const serverErrors = state.status === "error" ? state.fieldErrors : {};
  const errors =
    Object.keys(clientErrors).length > 0 ? clientErrors : serverErrors;
  const set = (patch: Partial<typeof EMPTY>) =>
    setValues((v) => ({ ...v, ...patch }));

  const request = () => ({
    requestId,
    actionType: values.actionType,
    targetDiscordId: values.targetDiscordId,
    reason: values.reason,
    ...(isTimeout ? { durationSeconds } : {}),
  });

  function send() {
    const data = new FormData();
    for (const [key, value] of Object.entries(request()))
      data.set(key, String(value));
    setConfirming(false);
    startTransition(() => formAction(data));
  }

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const parsed = moderationRequestSchema.safeParse(request());
    if (!parsed.success) {
      const found: Record<string, string> = {};
      for (const issue of parsed.error.issues) {
        found[String(issue.path[0] ?? "form")] ??= issue.message;
      }
      setClientErrors(found);
      setConfirming(false);
      return;
    }
    setClientErrors({});
    if (needsConfirm && !confirming) setConfirming(true);
    else send();
  }

  if (state.status === "ok" && state.requestId === requestId) {
    return (
      <Card role="region" aria-labelledby={`${id}-heading`}>
        <CardHeader>
          <CardTitle id={`${id}-heading`}>New moderation action</CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          <p role="status" className="flex items-start gap-2 text-sm">
            <CheckCircle2
              aria-hidden="true"
              className="mt-0.5 size-4 shrink-0 text-success"
            />
            <span>
              Request queued. The bot will apply it within a few seconds; the
              list below updates by itself.
              {botOffline
                ? " The bot is offline right now: if it does not start this request within 10 minutes, it expires and is not executed."
                : ""}
            </span>
          </p>
          <div className="flex flex-wrap gap-2">
            {state.caseId ? (
              <Button asChild size="sm" variant="outline">
                <Link href={`/moderation/cases/${state.caseId}`}>
                  View case
                </Link>
              </Button>
            ) : null}
            <Button
              size="sm"
              onClick={() => {
                setValues(EMPTY);
                setConfirming(false);
                setClientErrors({});
                setRequestId(crypto.randomUUID());
              }}
            >
              Create another
            </Button>
          </div>
        </CardContent>
      </Card>
    );
  }

  return (
    <Card role="region" aria-labelledby={`${id}-heading`}>
      <CardHeader>
        <CardTitle id={`${id}-heading`}>New moderation action</CardTitle>
        <CardDescription>
          Only owners and administrators see this. NEXUS saves the request and
          the bot applies it in Discord. The bot needs the Moderate Members
          permission and a role above the member to time them out.
        </CardDescription>
      </CardHeader>
      <CardContent>
        {botOffline ? (
          <p role="status" className="mb-4 flex items-start gap-2 text-sm">
            <TriangleAlert
              aria-hidden="true"
              className="mt-0.5 size-4 shrink-0 text-warning"
            />
            <span>
              The bot is offline. You can still queue a request, but the bot
              must come back online and start it within{" "}
              {MODERATION_REQUEST_TTL_MS / 60_000} minutes, or it expires.
            </span>
          </p>
        ) : null}
        <form onSubmit={onSubmit} noValidate className="space-y-4">
          {state.status === "error" ? (
            <p
              role="alert"
              className="flex items-start gap-1.5 text-sm text-destructive"
            >
              <TriangleAlert
                aria-hidden="true"
                className="mt-0.5 size-4 shrink-0"
              />
              {state.message}
            </p>
          ) : null}

          <fieldset disabled={pending || confirming} className="space-y-4">
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-1.5">
                <label htmlFor={`${id}-action`} className="text-sm font-medium">
                  Action
                </label>
                <select
                  id={`${id}-action`}
                  value={values.actionType}
                  onChange={(e) =>
                    set({ actionType: e.target.value as ModerationAction })
                  }
                  className={CONTROL}
                >
                  {MODERATION_ACTIONS.map((a) => (
                    <option key={a} value={a}>
                      {MODERATION_ACTION_LABELS[a]}
                    </option>
                  ))}
                </select>
              </div>
              <div className="space-y-1.5">
                <label htmlFor={`${id}-target`} className="text-sm font-medium">
                  Member&apos;s Discord user ID
                </label>
                <input
                  id={`${id}-target`}
                  inputMode="numeric"
                  autoComplete="off"
                  value={values.targetDiscordId}
                  onChange={(e) => set({ targetDiscordId: e.target.value })}
                  className={CONTROL}
                  aria-invalid={errors.targetDiscordId ? true : undefined}
                  aria-describedby={`${id}-target-hint`}
                />
                <p
                  id={`${id}-target-hint`}
                  className="text-xs text-muted-foreground"
                >
                  In Discord turn on Developer Mode (User Settings, Advanced),
                  then right-click the member and choose Copy User ID.
                </p>
                {errors.targetDiscordId ? (
                  <p className="text-xs text-destructive">
                    {errors.targetDiscordId}
                  </p>
                ) : null}
              </div>
            </div>

            {isTimeout ? (
              <div className="grid gap-4 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <label
                    htmlFor={`${id}-duration`}
                    className="text-sm font-medium"
                  >
                    Duration
                  </label>
                  <select
                    id={`${id}-duration`}
                    value={values.preset}
                    onChange={(e) => set({ preset: e.target.value })}
                    className={CONTROL}
                  >
                    {TIMEOUT_PRESETS.map((p) => (
                      <option key={p.seconds} value={p.seconds}>
                        {p.label}
                      </option>
                    ))}
                    <option value="custom">Custom (seconds)</option>
                  </select>
                </div>
                {values.preset === "custom" ? (
                  <div className="space-y-1.5">
                    <label
                      htmlFor={`${id}-custom`}
                      className="text-sm font-medium"
                    >
                      Custom duration (seconds)
                    </label>
                    <input
                      id={`${id}-custom`}
                      type="number"
                      inputMode="numeric"
                      min={TIMEOUT_MIN_SECONDS}
                      max={TIMEOUT_MAX_SECONDS}
                      step={1}
                      value={values.custom}
                      onChange={(e) => set({ custom: e.target.value })}
                      className={CONTROL}
                      aria-invalid={errors.durationSeconds ? true : undefined}
                    />
                    <p className="text-xs text-muted-foreground">
                      {TIMEOUT_MIN_SECONDS} to {TIMEOUT_MAX_SECONDS} seconds (28
                      days at most).
                    </p>
                  </div>
                ) : null}
                {errors.durationSeconds ? (
                  <p className="text-xs text-destructive sm:col-span-2">
                    {errors.durationSeconds}
                  </p>
                ) : null}
              </div>
            ) : null}

            <div className="space-y-1.5">
              <label htmlFor={`${id}-reason`} className="text-sm font-medium">
                Reason
              </label>
              <textarea
                id={`${id}-reason`}
                rows={3}
                maxLength={REASON_MAX}
                value={values.reason}
                onChange={(e) => set({ reason: e.target.value })}
                className={CONTROL}
                aria-invalid={errors.reason ? true : undefined}
                aria-describedby={`${id}-reason-hint`}
              />
              <p
                id={`${id}-reason-hint`}
                className="text-xs text-muted-foreground"
              >
                Required. Saved in the case and sent to Discord&apos;s audit log
                with the action.
              </p>
              {errors.reason ? (
                <p className="text-xs text-destructive">{errors.reason}</p>
              ) : null}
            </div>
          </fieldset>

          {confirming ? (
            <div
              role="group"
              aria-labelledby={`${id}-confirm`}
              className="space-y-3 rounded-lg border border-warning/50 bg-warning/10 p-4"
            >
              <p id={`${id}-confirm`} className="font-medium">
                {values.actionType === "TIMEOUT"
                  ? "Confirm timeout"
                  : "Confirm timeout removal"}
              </p>
              <dl className="grid gap-x-4 gap-y-1 text-sm sm:grid-cols-[auto_1fr]">
                <dt className="text-muted-foreground">Community</dt>
                <dd>{communityName}</dd>
                <dt className="text-muted-foreground">Member</dt>
                <dd>{values.targetDiscordId.trim()}</dd>
                {isTimeout ? (
                  <>
                    <dt className="text-muted-foreground">Duration</dt>
                    <dd>{formatDuration(Number(durationSeconds))}</dd>
                  </>
                ) : null}
                <dt className="text-muted-foreground">Reason</dt>
                <dd className="break-words">{sanitizeReason(values.reason)}</dd>
              </dl>
              <div className="flex flex-wrap gap-2">
                <Button
                  type="submit"
                  size="sm"
                  variant="destructive"
                  disabled={pending}
                >
                  {values.actionType === "TIMEOUT"
                    ? "Confirm and time out"
                    : "Confirm and remove timeout"}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => setConfirming(false)}
                >
                  Back
                </Button>
              </div>
            </div>
          ) : (
            <Button type="submit" disabled={pending} aria-busy={pending}>
              {pending ? (
                <>
                  <Loader2 aria-hidden="true" className="animate-spin" />
                  Sending...
                </>
              ) : (
                SUBMIT_LABEL[values.actionType]
              )}
            </Button>
          )}
        </form>
      </CardContent>
    </Card>
  );
}
