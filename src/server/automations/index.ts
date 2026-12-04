import "server-only";

export { canManageAutomations } from "./access";
export { getAutomationsPage, getRuleFormPage } from "./context";
export {
  deleteRule,
  resolveExecution,
  saveRule,
  setRuleEnabled,
} from "./mutations";
export type {
  AutomationErrorCode,
  AutomationResult,
  AutomationsOverview,
  ChannelOption,
  ExecutionView,
  ResolveChoice,
  RuleFormData,
  RuleView,
} from "./types";
