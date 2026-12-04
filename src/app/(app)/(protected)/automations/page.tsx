import { navMetadata } from "@/config/navigation";
import { AutomationsView } from "@/features/automations/components/automations-view";
import {
  automationsGate,
  inviteUrlFor,
} from "@/features/automations/page-gate";
import { requireUser } from "@/server/auth";
import { getAutomationsPage } from "@/server/automations";

export const metadata = navMetadata("/automations");

/**
 * Rules and execution history of the user's active community. The community
 * is never read from the URL; only owners and administrators get past the gate.
 */
export default async function AutomationsPage() {
  const user = await requireUser();
  const now = new Date();
  const data = await getAutomationsPage(user.id, now);
  const blocked = automationsGate(data, "/automations");
  if (blocked) return blocked;
  if (data?.status !== "ok" || !data.activity) return null;

  return (
    <AutomationsView
      community={data.community}
      bot={data.bot}
      data={data.activity}
      inviteUrl={inviteUrlFor(data.community.discordGuildId)}
      now={now}
    />
  );
}
