import { ExternalLink, Info, ShieldCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { MAX_RULES_PER_COMMUNITY, MAX_SEND_ATTEMPTS } from "@/lib/automations";

/** What a rule is, and the limits of what it counts. */
export function HowRulesWork() {
  return (
    <Card role="region" aria-labelledby="how-heading">
      <CardHeader>
        <CardTitle id="how-heading" className="flex items-center gap-2">
          <Info aria-hidden="true" className="size-4 text-muted-foreground" />
          How rules work
        </CardTitle>
        <CardDescription>
          One trigger and one action. Up to {MAX_RULES_PER_COMMUNITY} rules per
          community.
        </CardDescription>
      </CardHeader>
      <CardContent className="grid gap-6 text-sm sm:grid-cols-2">
        <section aria-labelledby="trigger-heading" className="space-y-1.5">
          <h3 id="trigger-heading" className="font-medium">
            Trigger: message threshold
          </h3>
          <p className="text-muted-foreground">
            Fires when the messages NEXUS has recorded in the current UTC day
            reach a number you choose, in one channel or across the server.
          </p>
        </section>
        <section aria-labelledby="action-heading" className="space-y-1.5">
          <h3 id="action-heading" className="font-medium">
            Action: send a message
          </h3>
          <p className="text-muted-foreground">
            The bot posts a fixed text in a channel you choose. The message
            never mentions anyone: @everyone, @here, roles and members are
            ignored.
          </p>
        </section>
        <ul className="list-disc space-y-1 pl-5 text-muted-foreground sm:col-span-2">
          <li>
            Only <strong className="font-medium">recorded</strong> messages are
            counted: those the bot saw while it was online and could see the
            channel. It is not every message that was ever sent in Discord, and
            NEXUS never reads their text.
          </li>
          <li>
            A rule fires at most once per UTC day. Editing it does not make it
            fire again today, and the count restarts at 00:00 UTC.
          </li>
          <li>
            If Discord refuses a send, the bot retries a few times (up to{" "}
            {MAX_SEND_ATTEMPTS} attempts). If Discord does not confirm a send,
            nothing is retried automatically: you decide in the history below.
          </li>
          <li>The bot must be running for rules to fire.</li>
        </ul>
      </CardContent>
    </Card>
  );
}

/** Which permissions the bot needs, and how existing installs get them. */
export function PermissionsPanel({
  inviteUrl,
  channelsWithoutPermission,
}: {
  inviteUrl: string | null;
  /** Sendable channels where the bot is known to be unable to post. */
  channelsWithoutPermission: number;
}) {
  return (
    <Card role="region" aria-labelledby="perms-heading">
      <CardHeader>
        <CardTitle id="perms-heading" className="flex items-center gap-2">
          <ShieldCheck
            aria-hidden="true"
            className="size-4 text-muted-foreground"
          />
          Bot permissions
        </CardTitle>
        <CardDescription>
          To post, the bot needs View Channels and Send Messages in the target
          channel. To time members out it also needs Moderate Members. It asks
          for nothing else.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3 text-sm">
        <p className="text-muted-foreground">
          If the bot was added before these features existed, it does{" "}
          <strong className="font-medium text-foreground">not</strong> have Send
          Messages or Moderate Members yet: changing the invite link does not
          change servers it is already in. Open the invite link again to
          re-authorize it, or give the NEXUS bot role the missing permission in
          Server Settings. To time a member out, the bot&apos;s role must also
          sit above that member&apos;s highest role. Channel permission
          overrides can still deny it in a specific channel, in which case the
          rule fails with a clear message instead of posting.
        </p>
        {channelsWithoutPermission > 0 ? (
          <p role="status" className="font-medium">
            The bot cannot post in {channelsWithoutPermission}{" "}
            {channelsWithoutPermission === 1 ? "channel" : "channels"} right
            now. The rule form marks them.
          </p>
        ) : null}
        {inviteUrl ? (
          <Button asChild variant="outline" size="sm">
            <a href={inviteUrl} target="_blank" rel="noopener noreferrer">
              Re-authorize the bot
              <ExternalLink aria-hidden="true" />
              <span className="sr-only">(opens in a new tab)</span>
            </a>
          </Button>
        ) : (
          <p className="text-xs text-muted-foreground">
            The invite link is unavailable because Discord sign-in is not
            configured on this NEXUS installation.
          </p>
        )}
      </CardContent>
    </Card>
  );
}
