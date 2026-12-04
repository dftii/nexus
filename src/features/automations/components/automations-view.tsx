import Link from "next/link";
import { Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { AutoRefresh } from "@/features/communities/components/auto-refresh";
import { BotStatusPanel } from "@/features/communities/components/bot-status";
import { CommunityHeader } from "@/features/communities/components/community-header";
import {
  MAX_RULES_PER_COMMUNITY,
  SENDABLE_CHANNEL_TYPES,
} from "@/lib/automations";
import type { OverviewBot } from "@/server/activity/context";
import type { AutomationsOverview } from "@/server/automations";
import type { UserCommunity } from "@/server/communities";
import { ExecutionHistory } from "./execution-history";
import { HowRulesWork, PermissionsPanel } from "./info-cards";
import { RuleList } from "./rule-list";

/** /automations for an OWNER or ADMIN of a community with the bot installed. */
export function AutomationsView({
  community,
  bot,
  data,
  inviteUrl,
  now,
}: {
  community: UserCommunity;
  bot: OverviewBot;
  data: AutomationsOverview;
  inviteUrl: string | null;
  now: Date;
}) {
  const atLimit = data.rules.length >= MAX_RULES_PER_COMMUNITY;
  const channelsWithoutPermission = data.channels.filter(
    (c) =>
      !c.deleted &&
      SENDABLE_CHANNEL_TYPES.has(c.type) &&
      c.botCanSend === false,
  ).length;

  return (
    <div className="mx-auto w-full max-w-5xl space-y-6">
      <CommunityHeader community={community} botStatus={bot.status} />
      {bot.status === "offline" ? (
        <BotStatusPanel
          status="offline"
          connectedAt={bot.connectedAt}
          lastSeenAt={bot.lastSeenAt}
          now={now}
        />
      ) : null}

      <HowRulesWork />
      <PermissionsPanel
        inviteUrl={inviteUrl}
        channelsWithoutPermission={channelsWithoutPermission}
      />

      <section aria-labelledby="rules-heading" className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h3
            id="rules-heading"
            className="text-lg font-semibold tracking-tight"
          >
            Rules
          </h3>
          {atLimit ? (
            <p className="text-sm text-muted-foreground">
              Limit of {MAX_RULES_PER_COMMUNITY} rules reached.
            </p>
          ) : (
            <Button asChild size="sm">
              <Link href="/automations/new">
                <Plus aria-hidden="true" />
                New rule
              </Link>
            </Button>
          )}
        </div>
        <RuleList rules={data.rules} channels={data.channels} now={now} />
      </section>

      <section aria-labelledby="history-heading" className="space-y-3">
        <h3
          id="history-heading"
          className="text-lg font-semibold tracking-tight"
        >
          Execution history
        </h3>
        <p className="text-sm text-muted-foreground">
          The latest 50 executions of this community, newest first.
        </p>
        <ExecutionHistory
          executions={data.executions}
          channels={data.channels}
          now={now}
        />
      </section>

      <AutoRefresh />
    </div>
  );
}
