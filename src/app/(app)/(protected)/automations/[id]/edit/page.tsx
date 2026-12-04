import type { Metadata } from "next";
import { RuleFormPage } from "@/features/automations/rule-form-page";

export const metadata: Metadata = { title: "Edit rule" };

export default async function EditRulePage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  return <RuleFormPage ruleId={(await params).id} />;
}
