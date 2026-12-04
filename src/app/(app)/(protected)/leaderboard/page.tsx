import { redirect } from "next/navigation";
import { navMetadata } from "@/config/navigation";
import { OverviewUnavailable } from "@/features/communities/components/overview-unavailable";
import { LeaderboardView } from "@/features/leaderboard/components/leaderboard-view";
import { buildBotInviteUrl } from "@/lib/discord-invite";
import { getAuthEnv, isAuthConfigured } from "@/lib/env";
import { parseLeaderboardParams } from "@/lib/leaderboard-params";
import { requireUser } from "@/server/auth";
import { getLeaderboardPage } from "@/server/engagement";

export const metadata = navMetadata("/leaderboard");

/**
 * XP leaderboard of the user's active community. The community is never read
 * from the URL: only `?period=` and `?page=` are, validated (invalid = default).
 */
export default async function LeaderboardPage({
  searchParams,
}: {
  searchParams: Promise<{ period?: unknown; page?: unknown }>;
}) {
  const user = await requireUser();
  const { period, page } = parseLeaderboardParams(await searchParams);
  const now = new Date();
  const data = await getLeaderboardPage(user.id, period, page, now);
  if (!data) redirect("/onboarding");
  if (data.status === "error") {
    return (
      <OverviewUnavailable
        community={data.community}
        href={`/leaderboard?period=${period}&page=${page}`}
      />
    );
  }

  const inviteUrl = isAuthConfigured()
    ? buildBotInviteUrl({
        clientId: getAuthEnv().AUTH_DISCORD_ID,
        guildId: data.community.discordGuildId,
      })
    : null;
  return <LeaderboardView data={data} inviteUrl={inviteUrl} now={now} />;
}
