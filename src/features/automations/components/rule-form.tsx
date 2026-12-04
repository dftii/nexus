"use client";

import {
  startTransition,
  useActionState,
  useEffect,
  useState,
  type FormEvent,
  type ReactNode,
} from "react";
import Link from "next/link";
import { Loader2, TriangleAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import {
  MESSAGE_CONTENT_MAX,
  RULE_NAME_MAX,
  ruleInputSchema,
  SENDABLE_CHANNEL_TYPES,
  THRESHOLD_MAX,
} from "@/lib/automations";
import type { ChannelOption } from "@/server/automations";
import { saveRuleAction } from "../actions";
import { botSendHint } from "../channels";
import { toRuleInput, type RuleFormValues } from "../form-values";
import { initialRuleFormState } from "../types";

/** Field path (as in `fieldErrors`) -> element id, in tab order. */
const FIELD_IDS: Record<string, string> = {
  name: "rule-name",
  "trigger.threshold": "rule-threshold",
  "trigger.channelId": "rule-trigger-channel",
  "action.channelId": "rule-action-channel",
  "action.content": "rule-content",
};

const CONTROL =
  "w-full rounded-md border border-input bg-background px-3 py-2 text-sm shadow-xs placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:border-destructive";

function firstErrorId(errors: Record<string, string>): string | undefined {
  const path = Object.keys(FIELD_IDS).find((p) => errors[p]);
  return path ? FIELD_IDS[path] : undefined;
}

function Field({
  id,
  label,
  error,
  hint,
  children,
}: {
  id: string;
  label: string;
  error?: string;
  hint?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="space-y-1.5">
      <label htmlFor={id} className="text-sm font-medium">
        {label}
      </label>
      {children}
      {hint ? (
        <p id={`${id}-hint`} className="text-xs text-muted-foreground">
          {hint}
        </p>
      ) : null}
      {error ? (
        <p id={`${id}-error`} className="text-xs text-destructive">
          {error}
        </p>
      ) : null}
    </div>
  );
}

/** `aria-*` wiring of a control to its hint and error text. */
const describe = (id: string, hint: boolean, error?: string) => ({
  "aria-invalid": error ? true : undefined,
  "aria-describedby":
    [hint ? `${id}-hint` : null, error ? `${id}-error` : null]
      .filter(Boolean)
      .join(" ") || undefined,
});

/**
 * Create / edit form, one component for both. The browser validates with the
 * same Zod schema as the server (which validates again and is the authority);
 * channels come only from the ones the bot has seen. `ruleId` null = create.
 */
export function RuleForm({
  ruleId,
  initial,
  channels,
}: {
  ruleId: string | null;
  initial: RuleFormValues;
  /** Live channels of the active community. */
  channels: readonly ChannelOption[];
}) {
  const [values, setValues] = useState<RuleFormValues>(() => ({
    ...initial,
    // A saved channel that no longer exists must be picked again.
    triggerChannelId: channels.some((c) => c.id === initial.triggerChannelId)
      ? initial.triggerChannelId
      : "",
    actionChannelId: channels.some((c) => c.id === initial.actionChannelId)
      ? initial.actionChannelId
      : "",
  }));
  const [clientErrors, setClientErrors] = useState<Record<
    string,
    string
  > | null>(null);
  const [state, formAction, pending] = useActionState(
    saveRuleAction,
    initialRuleFormState,
  );

  const sendable = channels.filter((c) => SENDABLE_CHANNEL_TYPES.has(c.type));
  const noChannels = sendable.length === 0;
  const serverErrors = state.status === "error" ? state.fieldErrors : {};
  const errors = clientErrors ?? serverErrors;
  const formError =
    clientErrors === null && state.status === "error" ? state.message : null;
  const target = sendable.find((c) => c.id === values.actionChannelId);
  const targetHint = botSendHint(target);

  // After a server answer with field errors, move focus to the first one.
  useEffect(() => {
    if (state.status === "error") {
      document.getElementById(firstErrorId(state.fieldErrors) ?? "")?.focus();
    }
  }, [state]);

  const set = <K extends keyof RuleFormValues>(
    key: K,
    value: RuleFormValues[K],
  ) => setValues((v) => ({ ...v, [key]: value }));

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const parsed = ruleInputSchema.safeParse(toRuleInput(values));
    if (!parsed.success) {
      const found: Record<string, string> = {};
      for (const issue of parsed.error.issues) {
        found[issue.path.join(".")] ??= issue.message;
      }
      setClientErrors(found);
      document.getElementById(firstErrorId(found) ?? "")?.focus();
      return;
    }
    setClientErrors(null);
    const data = new FormData();
    if (ruleId) data.set("ruleId", ruleId);
    data.set("name", values.name);
    if (values.enabled) data.set("enabled", "on");
    data.set("threshold", values.threshold);
    data.set("triggerChannelId", values.triggerChannelId);
    data.set("actionChannelId", values.actionChannelId);
    data.set("content", values.content);
    startTransition(() => formAction(data));
  }

  return (
    <Card>
      <CardContent>
        <form onSubmit={onSubmit} noValidate>
          <fieldset disabled={noChannels} className="min-w-0 space-y-5">
            <legend className="sr-only">
              {ruleId ? "Edit rule" : "New rule"}
            </legend>
            {noChannels ? (
              <p
                role="status"
                className="flex items-start gap-1.5 text-sm text-warning-foreground"
              >
                <TriangleAlert
                  aria-hidden="true"
                  className="mt-0.5 size-4 shrink-0 text-warning"
                />
                NEXUS only offers text channels the bot has seen, and it has
                seen none yet. Start the bot (it must be in this server), wait a
                minute and reload this page. Rules cannot be saved until then.
              </p>
            ) : null}
            {formError ? (
              <p
                role="alert"
                className="flex items-start gap-1.5 text-sm text-destructive"
              >
                <TriangleAlert
                  aria-hidden="true"
                  className="mt-0.5 size-4 shrink-0"
                />
                {formError}
              </p>
            ) : null}

            <Field
              id="rule-name"
              label="Name"
              error={errors["name"]}
              hint="Only you and other administrators see it."
            >
              <input
                id="rule-name"
                type="text"
                maxLength={RULE_NAME_MAX}
                autoComplete="off"
                value={values.name}
                onChange={(e) => set("name", e.target.value)}
                className={CONTROL}
                {...describe("rule-name", true, errors["name"])}
              />
            </Field>

            <fieldset className="space-y-4 rounded-lg border p-4">
              <legend className="px-1 text-sm font-medium">When</legend>
              <Field
                id="rule-threshold"
                label="Recorded messages in a UTC day"
                error={errors["trigger.threshold"]}
                hint={`Whole number from 1 to ${THRESHOLD_MAX}. Counts only messages NEXUS recorded.`}
              >
                <input
                  id="rule-threshold"
                  type="number"
                  inputMode="numeric"
                  min={1}
                  max={THRESHOLD_MAX}
                  step={1}
                  value={values.threshold}
                  onChange={(e) => set("threshold", e.target.value)}
                  className={CONTROL}
                  {...describe(
                    "rule-threshold",
                    true,
                    errors["trigger.threshold"],
                  )}
                />
              </Field>
              <Field
                id="rule-trigger-channel"
                label="Count messages in"
                error={errors["trigger.channelId"]}
              >
                <select
                  id="rule-trigger-channel"
                  value={values.triggerChannelId}
                  onChange={(e) => set("triggerChannelId", e.target.value)}
                  className={CONTROL}
                  {...describe(
                    "rule-trigger-channel",
                    false,
                    errors["trigger.channelId"],
                  )}
                >
                  <option value="">Every channel</option>
                  {channels.map((c) => (
                    <option key={c.id} value={c.id}>
                      #{c.name}
                    </option>
                  ))}
                </select>
              </Field>
            </fieldset>

            <fieldset className="space-y-4 rounded-lg border p-4">
              <legend className="px-1 text-sm font-medium">Then</legend>
              <Field
                id="rule-action-channel"
                label="Post in"
                error={errors["action.channelId"]}
                hint={targetHint ?? undefined}
              >
                <select
                  id="rule-action-channel"
                  value={values.actionChannelId}
                  onChange={(e) => set("actionChannelId", e.target.value)}
                  className={CONTROL}
                  {...describe(
                    "rule-action-channel",
                    targetHint !== null,
                    errors["action.channelId"],
                  )}
                >
                  <option value="">Choose a channel</option>
                  {sendable.map((c) => (
                    <option key={c.id} value={c.id}>
                      #{c.name}
                      {c.botCanSend === false
                        ? " (bot can't post here)"
                        : c.botCanSend === null
                          ? " (permission unknown)"
                          : ""}
                    </option>
                  ))}
                </select>
              </Field>
              <Field
                id="rule-content"
                label="Message"
                error={errors["action.content"]}
                hint={`${values.content.length}/${MESSAGE_CONTENT_MAX} characters. Plain text; it never pings anyone, so @mentions will not notify.`}
              >
                <textarea
                  id="rule-content"
                  rows={5}
                  maxLength={MESSAGE_CONTENT_MAX}
                  value={values.content}
                  onChange={(e) => set("content", e.target.value)}
                  className={CONTROL}
                  {...describe("rule-content", true, errors["action.content"])}
                />
              </Field>
            </fieldset>

            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={values.enabled}
                onChange={(e) => set("enabled", e.target.checked)}
                className="size-4 accent-primary"
              />
              Enabled (a paused rule never fires)
            </label>

            <div className="flex flex-wrap items-center gap-3">
              <Button type="submit" disabled={pending} aria-busy={pending}>
                {pending ? (
                  <>
                    <Loader2 aria-hidden="true" className="animate-spin" />
                    Saving...
                  </>
                ) : ruleId ? (
                  "Save changes"
                ) : (
                  "Create rule"
                )}
              </Button>
              <Button asChild variant="ghost">
                <Link href="/automations">Cancel</Link>
              </Button>
            </div>
          </fieldset>
        </form>
      </CardContent>
    </Card>
  );
}
