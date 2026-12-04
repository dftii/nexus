import type { Metadata } from "next";
import { RuleFormPage } from "@/features/automations/rule-form-page";

export const metadata: Metadata = { title: "New rule" };

export default function NewRulePage() {
  return <RuleFormPage ruleId={null} />;
}
