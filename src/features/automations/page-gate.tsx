import type { ReactNode } from "react";
import Link from "next/link";
import { redirect } from "next/navigation";
import { ArrowLeft, Lock } from "lucide-react";
import { EmptyState } from "@/components/common/empty-state";
import { Button } from "@/components/ui/button";
import { BotInstallPanel } from "@/features/communities/components/bot-install-panel";
import { CommunityHeader } from "@/features/communities/components/community-header";
import { OverviewUnavailable } from "@/features/communities/components/overview-unavailable";
import { buildBotInviteUrl } from "@/lib/discord-invite";
import { getAuthEnv, isAuthConfigured } from "@/lib/env";
import type { ActivityResult } from "@/server/activity/context";
import { canManageAutomations } from "@/server/automations";

/** Invite link for `guildId`, or null when Discord sign-in is not configured. */
export function inviteUrlFor(guildId: string): string | null {
  return isAuthConfigured()
    ? buildBotInviteUrl({
        clientId: getAuthEnv().AUTH_DISCORD_ID,
        guildId,
      })
    : null;
}

/**
 * What the three automation pages show when they cannot show their content,
 * in order: no community (redirect to onboarding), database error, a role that
 * may not manage automations, bot not installed. Null = render the content.
 */
export function automationsGate(
  data: ActivityResult<unknown> | null,
  retryHref: string,
): ReactNode | null {
  if (!data) redirect("/onboarding");
  if (data.status === "error") {
    return <OverviewUnavailable community={data.community} href={retryHref} />;
  }
  const { community, bot } = data;
  if (!canManageAutomations(community.role)) {
    return (
      <div className="mx-auto w-full max-w-4xl space-y-6">
        <CommunityHeader community={community} botStatus={bot.status} />
        <EmptyState
          icon={Lock}
          title="Automations are for owners and administrators"
          description="Ask an owner or administrator of this community to manage rules. You can still use the rest of NEXUS."
          action={
            <Button asChild variant="outline">
              <Link href="/">
                <ArrowLeft aria-hidden="true" />
                Back to Overview
              </Link>
            </Button>
          }
        />
      </div>
    );
  }
  if (bot.status === "not_installed") {
    return (
      <div className="mx-auto w-full max-w-4xl space-y-6">
        <CommunityHeader community={community} botStatus={bot.status} />
        <BotInstallPanel
          communityName={community.name}
          discordGuildId={community.discordGuildId}
          inviteUrl={inviteUrlFor(community.discordGuildId)}
        />
      </div>
    );
  }
  return null;
}
