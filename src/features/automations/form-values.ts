import type { RuleView } from "@/server/automations";

/** What the form holds: raw strings, exactly as typed or selected. */
export interface RuleFormValues {
  name: string;
  enabled: boolean;
  threshold: string;
  /** "" = every channel. */
  triggerChannelId: string;
  actionChannelId: string;
  content: string;
}

/**
 * The input `ruleInputSchema` validates. The browser form and the server
 * action both build it with this, so they validate the same shape.
 */
export function toRuleInput(v: RuleFormValues): unknown {
  return {
    name: v.name,
    enabled: v.enabled,
    trigger: {
      threshold: v.threshold,
      window: "UTC_DAY",
      channelId: v.triggerChannelId || null,
    },
    action: { channelId: v.actionChannelId, content: v.content },
  };
}

/** Form values for `rule` (null = a new rule; an invalid saved config starts blank). */
export function ruleFormValues(rule: RuleView | null): RuleFormValues {
  const config = rule?.config;
  return {
    name: rule?.name ?? "",
    enabled: rule?.enabled ?? true,
    threshold: config ? String(config.trigger.threshold) : "100",
    triggerChannelId: config?.trigger.channelId ?? "",
    actionChannelId: config?.action.channelId ?? "",
    content: config?.action.content ?? "",
  };
}
