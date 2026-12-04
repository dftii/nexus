import type { ReactNode } from "react";
import Link from "next/link";
import { ArrowLeft, Lock } from "lucide-react";
import { EmptyState } from "@/components/common/empty-state";
import { Button } from "@/components/ui/button";
import { BotInstallPanel } from "@/features/communities/components/bot-install-panel";
import { CommunityHeader } from "@/features/communities/components/community-header";
import { OverviewUnavailable } from "@/features/communities/components/overview-unavailable";
import { redirect } from "next/navigation";
import { buildBotInviteUrl } from "@/lib/discord-invite";
import { getAuthEnv, isAuthConfigured } from "@/lib/env";
import type { ActivityResult } from "@/server/activity/context";
import { canViewModeration } from "@/server/moderation";

/**
 * What the moderation pages show when they cannot show their content, in
 * order: no community (redirect to onboarding), database error, a role that
 * may not view moderation, bot not installed. Null = render the content.
 */
export function moderationGate(
  data: ActivityResult<unknown> | null,
  retryHref: string,
): ReactNode | null {
  if (!data) redirect("/onboarding");
  if (data.status === "error") {
    return <OverviewUnavailable community={data.community} href={retryHref} />;
  }
  const { community, bot } = data;
  if (!canViewModeration(community.role)) {
    return (
      <div className="mx-auto w-full max-w-4xl space-y-6">
        <CommunityHeader community={community} botStatus={bot.status} />
        <EmptyState
          icon={Lock}
          title="Moderation is for owners, administrators and moderators"
          description="Ask an owner or administrator of this community for access. You can still use the rest of NEXUS."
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
          inviteUrl={
            isAuthConfigured()
              ? buildBotInviteUrl({
                  clientId: getAuthEnv().AUTH_DISCORD_ID,
                  guildId: community.discordGuildId,
                })
              : null
          }
        />
      </div>
    );
  }
  return null;
}
