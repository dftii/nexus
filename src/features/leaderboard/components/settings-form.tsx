"use client";

import {
  startTransition,
  useActionState,
  useState,
  type FormEvent,
} from "react";
import { Loader2, TriangleAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  COOLDOWN_SECONDS,
  DAILY_XP_CAP,
  XP_PER_MESSAGE,
  type EngagementSettings,
} from "@/lib/engagement";
import { saveSettingsAction } from "../actions";
import { initialSettingsFormState } from "../types";

const CONTROL =
  "w-full rounded-md border border-input bg-background px-3 py-2 text-sm shadow-xs focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none disabled:opacity-50 aria-invalid:border-destructive";

const NUMBER_FIELDS = [
  {
    name: "xpPerMessage",
    label: "XP per message",
    range: XP_PER_MESSAGE,
    hint: "XP a qualifying message earns.",
  },
  {
    name: "cooldownSeconds",
    label: "Cooldown (seconds)",
    range: COOLDOWN_SECONDS,
    hint: "Minimum time between two XP awards to the same member.",
  },
  {
    name: "dailyXpCap",
    label: "Daily XP cap",
    range: DAILY_XP_CAP,
    hint: "Most XP one member can earn per UTC day.",
  },
] as const;

/** OWNER / ADMIN form. The server validates with the same Zod schema and is the authority. */
export function SettingsForm({ initial }: { initial: EngagementSettings }) {
  const [values, setValues] = useState({
    enabled: initial.enabled,
    xpPerMessage: String(initial.xpPerMessage),
    cooldownSeconds: String(initial.cooldownSeconds),
    dailyXpCap: String(initial.dailyXpCap),
  });
  const [state, formAction, pending] = useActionState(
    saveSettingsAction,
    initialSettingsFormState,
  );
  const errors = state.status === "error" ? state.fieldErrors : {};

  // A plain submit handler (not a form action) keeps what the user typed on error.
  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData();
    if (values.enabled) data.set("enabled", "on");
    data.set("xpPerMessage", values.xpPerMessage);
    data.set("cooldownSeconds", values.cooldownSeconds);
    data.set("dailyXpCap", values.dailyXpCap);
    startTransition(() => formAction(data));
  }

  return (
    <Card role="region" aria-labelledby="xp-settings-heading">
      <CardHeader>
        <CardTitle id="xp-settings-heading">XP settings</CardTitle>
        <CardDescription>
          Only owners and administrators see this. Turning XP on starts counting
          from that moment: earlier messages never earn XP.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <form onSubmit={onSubmit} noValidate className="space-y-5">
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
          {state.status === "ok" ? (
            <p role="status" className="text-sm text-muted-foreground">
              Settings saved.
            </p>
          ) : null}

          <label className="flex items-center gap-2 text-sm font-medium">
            <input
              type="checkbox"
              checked={values.enabled}
              onChange={(e) =>
                setValues((v) => ({ ...v, enabled: e.target.checked }))
              }
              className="size-4 accent-primary"
            />
            XP enabled
          </label>

          <div className="grid gap-4 sm:grid-cols-3">
            {NUMBER_FIELDS.map(({ name, label, range, hint }) => (
              <div key={name} className="space-y-1.5">
                <label htmlFor={`xp-${name}`} className="text-sm font-medium">
                  {label}
                </label>
                <input
                  id={`xp-${name}`}
                  type="number"
                  inputMode="numeric"
                  min={range.min}
                  max={range.max}
                  step={1}
                  value={values[name]}
                  onChange={(e) =>
                    setValues((v) => ({ ...v, [name]: e.target.value }))
                  }
                  className={CONTROL}
                  aria-invalid={errors[name] ? true : undefined}
                  aria-describedby={`xp-${name}-hint${errors[name] ? ` xp-${name}-error` : ""}`}
                />
                <p
                  id={`xp-${name}-hint`}
                  className="text-xs text-muted-foreground"
                >
                  {hint} {range.min} to {range.max}.
                </p>
                {errors[name] ? (
                  <p
                    id={`xp-${name}-error`}
                    className="text-xs text-destructive"
                  >
                    {errors[name]}
                  </p>
                ) : null}
              </div>
            ))}
          </div>

          <Button type="submit" disabled={pending} aria-busy={pending}>
            {pending ? (
              <>
                <Loader2 aria-hidden="true" className="animate-spin" />
                Saving...
              </>
            ) : (
              "Save settings"
            )}
          </Button>
        </form>
      </CardContent>
    </Card>
  );
}
