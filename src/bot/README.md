# NEXUS Discord bot

The bot is a **separate, long-running Node process** in the same package as the
web app (`src/bot/index.ts`, run with `tsx`). It is not part of `next build` or
`next dev`; nothing starts it automatically.

What it does, and nothing more:

1. Connects to the Discord Gateway.
2. Records **metadata** of the messages sent in allowlisted servers that already
   exist in NEXUS (a row per message in `message_events`).
3. Tells the database whether it is installed in each of those servers
   (`communities.bot_connected_at`) and that it is alive
   (`communities.bot_last_seen_at`, a heartbeat).
4. Rolls the messages up into daily totals, deletes raw messages past the
   retention window once those totals are verified, and keeps a label (name) per
   channel (see [Analytics maintenance](#analytics-maintenance-phase-4)).
5. Evaluates the automation rules created in the web app and, when one fires,
   posts its fixed text in the chosen channel (see
   [Automations](#automations-phase-5)). This is the only thing the bot writes to
   Discord.
6. When a community has turned XP on, awards XP for the messages it stores, in the
   same database transaction as the message row (see
   [XP and leaderboards](#xp-and-leaderboards-phase-6)).

The web app reads those rows to show the bot status and the activity numbers on
the Overview and `/analytics`. It never talks to the bot directly: the database is
the only interface between the two processes.

## Architecture

```
Discord Gateway
   |  (discord.js, intents Guilds + GuildMessages)
   v
handlers/            thin: map discord.js objects to ids and delegate
   |   guilds.ts      guildCreate / guildDelete -> installation service
   |   messages.ts    messageCreate             -> ingestion
   |   lifecycle.ts   ready, shard disconnect/resume, errors -> logs
   |   channels.ts    channel / thread events + guildCreate -> channel sync
   |                   (+ role / own-member updates -> resync, bot_can_send)
   |   automation-discord.ts  discord.js adapters for the evaluator:
   |                   send (classify errors), cache-only channel checks
   v
services/            no discord.js imports; talk to a narrow BotRepository
   |   allowlist       parse and apply DISCORD_GUILD_ALLOWLIST (fail closed)
   |   message-events  classify a message, keep only 4 fields (+ the author's
   |                   username, for XP only), count rejections
   |   ingestion       classify + enqueue
   |   batch-writer    buffered, idempotent, retrying, bounded
   |   installation    reconcile on ready, connect / disconnect a community
   |   community-cache guild id -> community id for the allowlisted guilds
   |   heartbeat       refresh cache, connect late communities, touch last-seen
   |   aggregation     daily totals + watermark (PostgreSQL GROUP BY)
   |   retention       verified deletion of old raw events
   |   analytics-maintenance  15-minute scheduler for the two jobs above
   |   channel-sync    channel and thread names into discord_channels
   |   automation-evaluator   60-second rule evaluation, claim, send, record
   |   automation-repository  the SQL of the evaluator (claim, transitions)
   |   xp              pure XP awarding rules (computeXpAwards, no I/O)
   |   repository      the only code that talks to Prisma (insertMessageEvents
   |                   inserts the events and awards XP in one transaction)
   v
PostgreSQL (shared Prisma core: src/server/db/prisma.ts)
   ^
   |  read-only queries: src/server/activity (server-only)
Next.js web app (Overview, Analytics)
```

Boundaries (enforced by ESLint): `src/bot` may import `src/lib`, `src/generated`
and `@/server/db/prisma` (the framework-agnostic Prisma core). It must not import
`@/server/db` (the `server-only` entry), `@/server/auth` or `next/*`, because
`server-only` throws outside React Server environments. `src/app`, `src/server`
and `src/lib` must not import `@/bot/**`.

Exit codes: `0` clean shutdown, `1` runtime failure (login failed, unhandled
error), `2` invalid configuration.

## Environment variables

Read from the process environment; the scripts also load `.env` if it exists.

| Variable                       | Required      | Notes                                                                                                                                                                                     |
| ------------------------------ | ------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `DISCORD_BOT_TOKEN`            | Yes           | Developer Portal -> your application -> **Bot** -> Reset Token. Only the bot reads it; never commit it.                                                                                   |
| `DATABASE_URL`                 | Yes           | Same PostgreSQL as the web app.                                                                                                                                                           |
| `DISCORD_GUILD_ALLOWLIST`      | To store data | Comma-separated server ids (17 to 20 digits). Empty or missing: the bot logs in but stores nothing. An invalid entry is a startup error.                                                  |
| `BOT_HEARTBEAT_INTERVAL_MS`    | No            | Default `60000`; bounded to 5000-120000.                                                                                                                                                  |
| `MESSAGE_EVENT_RETENTION_DAYS` | No            | Default `30`; integer 30-365 (anything else is a startup error, exit code 2). Raw events older than this are deleted after their daily aggregate is verified (see Analytics maintenance). |

The web app needs no new variable: the invite link reuses the public OAuth
Client ID (`AUTH_DISCORD_ID`).

## Analytics maintenance (Phase 4)

Started from the ready handler after the installation reconcile. It runs a
catch-up pass at once, then one every 15 minutes (`setInterval`, unref'd). It is
single-flight (a tick that overlaps a running pass is skipped) and independent of
message handling. Each pass:

1. **Channel sync** (the scheduler's `beforeRun` hook): names of text, announcement,
   voice and stage channels and threads are upserted into `discord_channels` from
   the Gateway guild cache for every community the bot knows. This also heals
   missed events. A failure only logs (`channel_sync_failed`,
   `analytics_before_run_failed`).
2. **Aggregation**, per community (`services/aggregation.ts`), in one transaction
   guarded by `pg_advisory_xact_lock` (so two runs, even from two processes, never
   overlap). It recomputes with PostgreSQL `GROUP BY` / `COUNT(DISTINCT)`:
   - every UTC day from the watermark + 1 (or the earliest raw day when the
     watermark is null) through yesterday: catch-up after downtime and the first
     backfill. These days are not limited by the retention cutoff;
   - days at or before the watermark that received events stored since the
     previous run (10-minute safety margin), but only days at or after the
     retention cutoff;
   - writing `community_daily_activity` and `channel_daily_activity` with upserts
     (idempotent; days without events get no row; rows are never deleted), then
     setting `analytics_finalized_through = max(watermark, yesterday)` and
     `analytics_aggregated_at`. Today is never finalized.
3. **Retention**, per community and only if its aggregation succeeded
   (`services/retention.ts`), in one transaction under the same lock. It may
   delete raw events with `occurred_at` before `min(today - retention days,
watermark + 1 day)`; with no watermark it deletes nothing, and today is never
   deleted. First it verifies every UTC day in that range: the community
   aggregate row must exist, the raw count must be less than or equal to the
   aggregate count (a purge cut short by the batch cap leaves a day partly deleted,
   which is fine), and the channel rows must add up exactly to the community row.
   If any day fails, nothing is deleted for that community, `retention_skipped` is
   logged (counts only) and the raw events stay. Otherwise it deletes in batches
   of 5000, at most 20 batches per run; the next run continues.

Events older than the retention cutoff are refused at ingestion (rejection reason
`too_old`), so a day that was purged cannot receive a late raw row. One known edge:
an event for a day that crosses the cutoff, accepted just before midnight UTC and
flushed after it, can make that day impossible to recompute. Retention then logs
`retention_skipped` for that community on every pass until it is fixed by hand;
nothing is lost, the raw data is kept.

One community failing is logged (`analytics_community_failed`, with
`stage: "aggregation"` or `"retention"`) and does not stop the others. Only the bot
process aggregates or deletes; nothing destructive runs in the web app.

On shutdown the scheduler stops its timer and waits up to 10 seconds for the pass
in flight (`analytics_stop_timeout` if it does not finish), before the message
buffer is flushed. A pass in flight finishes its current community and no new one
starts.

Channel names come from the Gateway cache that the `Guilds` intent already
provides; there are no REST calls and no extra intent. Create and update events
(channel and thread) upsert a row, delete events set `deleted_at` and keep the
name, and `guildCreate` syncs the whole guild. Only id, name and type are stored.

### Verifying it by hand

1. Start the bot (`npm run bot:start`) and send a few messages in the test server.
2. Watch the logs for `analytics_run_started` and `analytics_run_finished`
   (`communities`, `failed`, `daysAggregated`, `rowsDeleted`, `durationMs`). A pass
   happens at start and every 15 minutes.
3. Inspect the tables with `npm run db:studio`: `community_daily_activity` and
   `channel_daily_activity` get rows only for UTC days that already ended (today is
   not aggregated until tomorrow), `communities.analytics_finalized_through` should
   equal yesterday, and `discord_channels` should list the channel names.
4. Open `/analytics`: the "About this data" panel shows "Daily totals through"
   (the watermark) and "Daily totals updated" (the last aggregation).

Retention only deletes after the retention window (30 days at least), so it cannot
be seen on fresh data; the integration tests exercise it (`npm run test:db`).

## Automations (Phase 5)

Started from the ready handler right after the analytics scheduler
(`services/automation-evaluator.ts`). Rules are rows in `automation_rules`, written
by the web app; the bot evaluates them and posts. Decisions: ADR-039 to ADR-044.

**Schedule.** A catch-up pass at once, then one every 60 s (`setInterval`, unref'd).
Single-flight: a tick that overlaps a running pass is skipped. Independent of
message handling. A pass visits the enabled rules of the communities in the bot's
cache (allowlisted servers that exist in NEXUS), oldest first. A rule whose saved
trigger or action fails the shared Zod schema is skipped and logged
(`automation_rule_invalid`); an error on one rule is logged
(`automation_rule_failed`) and the others continue.

**Trigger.** MESSAGE_THRESHOLD: the recorded raw `message_events` of the rule's
community in the current UTC day `[00:00Z, next 00:00Z)`, with the rule's optional
channel filter, are counted and compared with the threshold. Only recorded
messages count: while the bot is offline or not installed nothing is counted. No
message text is read.

**Action.** SEND_CHANNEL_MESSAGE: the fixed text (at most 2000 characters, no
templates) is sent with `allowedMentions: { parse: [] }`, so it can never ping a
user, a role, `@everyone` or `@here`. The channel must be a text (0) or
announcement (5) channel of the rule's own community.

**At most once per rule per UTC day.** The first pass that reaches the threshold
inserts the day's execution (`idempotency_key = <ruleId>:<YYYY-MM-DD>`, UNIQUE,
`INSERT ... ON CONFLICT DO NOTHING`). Only the winner of that insert sends. Editing
a rule does not reset today's execution. When a stale or retryable execution is
picked up again, the rule's **current** channel is used (`discord_channel_id` is
updated when it goes to `RUNNING`).

**States.**

| Status      | Meaning                                                                                                                                             |
| ----------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| `PENDING`   | Claimed, nothing sent. If untouched for over 5 minutes (a crash before sending) the next pass resumes it.                                           |
| `RUNNING`   | The send is in flight. If untouched for over 5 minutes (a crash mid-send) it becomes `UNCERTAIN` / `INTERRUPTED`: the message may have been posted. |
| `SUCCEEDED` | Discord confirmed; the message id is stored.                                                                                                        |
| `FAILED`    | A definite failure, retryable or not. Retryable ones are tried again on later passes, at most 3 attempts, only on the same UTC day.                 |
| `UNCERTAIN` | No confirmation. **Never retried automatically.** An owner or admin resolves it in `/automations` (below).                                          |

**Checks before sending** (Gateway cache only, no REST). A failure here is a
`FAILED` execution and **also counts as an attempt**, so a guild outage cannot
retry forever:

1. The channel is a non-deleted `discord_channels` row of the rule's community
   (`CHANNEL_NOT_FOUND`, or `CHANNEL_NOT_IN_COMMUNITY` for an unknown or another
   community's channel).
2. The guild is cached and available and the bot's own member is cached
   (`GUILD_UNAVAILABLE`, retryable); the channel is in the cache and belongs to
   that guild (`CHANNEL_NOT_FOUND` / `CHANNEL_NOT_IN_COMMUNITY`).
3. The channel type is text or announcement (`CHANNEL_NOT_SENDABLE`).
4. `permissionsFor(me)` has View Channel and Send Messages
   (`MISSING_PERMISSIONS`).

Then `PENDING -> RUNNING` in one statement that also requires the rule to still be
enabled (a rule paused after the claim ends as `FAILED` / `RULE_DISABLED`,
retryable, so re-enabling it the same day may continue).

**Outcome of the send** (`classifySendError`): what matters is whether Discord
answered.

| Result                                | Execution                      | Retryable |
| ------------------------------------- | ------------------------------ | --------- |
| Message created                       | `SUCCEEDED`                    | -         |
| 429 or rate-limit rejection           | `FAILED` `RATE_LIMITED`        | yes       |
| 403, code 50013 or 50001              | `FAILED` `MISSING_PERMISSIONS` | no        |
| 404 or code 10003                     | `FAILED` `CHANNEL_NOT_FOUND`   | no        |
| Any other 4xx                         | `FAILED` `DISCORD_ERROR`       | no        |
| 5xx                                   | `UNCERTAIN` `SEND_UNCONFIRMED` | no        |
| Timeout, network error, anything else | `UNCERTAIN` `SEND_UNCONFIRMED` | no        |

Nothing is retried within the same pass. The bot client is created with
`rest.retries: 0`, because `@discordjs/rest` would otherwise retry 5xx and network
errors itself and could post the same message twice, and with
`rest.rejectOnRateLimit: ["/channels/"]`, because otherwise a 429 would sleep
inside the pass instead of surfacing as `RATE_LIMITED` (retried on a later pass).
The bot makes no other REST calls that would need retries.

**Resolving an `UNCERTAIN` execution** (web, OWNER or ADMIN, once per execution):
_mark as sent_ makes it `SUCCEEDED` and records who and when; _allow a retry_
makes it a retryable `FAILED`, but only on the execution's own UTC day and with
fewer than 3 attempts. On a past day only the resolution is recorded (a retry
would post a stale message).

**Channel permission hint.** `discord_channels.bot_can_send` is computed on every
channel sync from the Gateway cache (View Channel + Send Messages through
`permissionsFor(me)`; `NULL` when unknown, or for threads). A guild is re-synced
on `GuildRoleUpdate` and on `GuildMemberUpdate` of the bot itself, and every
15-minute analytics pass re-syncs all guilds, which heals a missed event. It only
feeds a hint in the rule editor; the bot re-checks before every send. Each role
update triggers one re-sync (no debounce).

**Shutdown.** `stop(10 s)` clears the timer and waits for the pass in flight
(`automation_stop_timeout` if it does not finish), before the message buffer is
flushed and the client destroyed, so a send in flight is recorded first.

**Logs** (JSON, counts and ids only; never the message text, never author ids):
`automation_run_started`, `automation_run_finished`, `automation_executed`,
`automation_rule_invalid`, `automation_rule_failed` (see the table below).

**Known limits.** Live Discord is untested. `guild.members.me` must be in the cache
(it comes with the `Guilds` intent; not yet checked live). If recording the result
fails after a successful send, the execution turns `UNCERTAIN` after 5 minutes and
the Discord message id is lost. The 25-rule cap per community is enforced
count-then-create in the web app and may be overshot by one or two under a race.
Only recorded messages count.

## XP and leaderboards (Phase 6)

No separate job: XP is awarded inside `insertMessageEvents`
(`services/repository.ts`) while a batch is stored, with the pure rules in
`services/xp.ts` (`computeXpAwards`). Decisions: ADR-045 to ADR-047. The web side
(`/leaderboard`, the settings form) is described in the
[main README](../../README.md#xp-and-leaderboards).

**When a message earns XP.** All of these must hold:

1. The message passed the usual checks (not a bot, webhook, system or DM message;
   allowlisted server with a NEXUS community; not too old).
2. Its `message_events` row was inserted by this very transaction. A duplicate
   delivery (`skipped`) never earns XP.
3. The community has a settings row with `enabled = true` and valid values
   (XP per message 1-100, cooldown 10-3600 s, daily cap 100-5000). Default
   without a row: XP off. An enabled row that is out of range, or has no
   `enabled_at`, earns nothing and logs `xp_settings_invalid` (with the community
   id only, once per batch).
4. `occurredAt >= enabled_at`. `enabled_at` is set when an admin turns XP on from
   off, so nothing is retroactive: older messages never count, even if they are
   delivered or retried late.
5. **Cooldown:** the member has no previous award, or `occurredAt` is at least
   `cooldown_seconds` after the `occurredAt` of their last awarded message. A
   message inside the cooldown, or older than the last award (out of order),
   earns nothing and does not restart the cooldown. If two concurrent batches
   commit in the reverse order of their messages, a message can therefore be
   skipped as "out of order": the bot awards slightly less in that case, never
   more.
6. **Daily cap:** the UTC day of `occurredAt` has room left. The award is
   `min(xp_per_message, daily_xp_cap - XP already earned that day)`, so a member
   never exceeds the cap and the last award of a day may be smaller.

**Levels.** Total XP is stored, the level is derived: level N needs
`100 x (N - 1)^2` total XP (level 2 at 100, level 3 at 400, level 4 at 900).

**Transaction.** One `$transaction` (timeout 15 s): insert the events with
`createManyAndReturn` + `skipDuplicates`, load the enabled settings, then per valid
community (sorted by id) take `pg_advisory_xact_lock(hashtext('nexus:xp:' ||
communityId))`, read the members' state **after** the lock, compute and upsert
`community_member_experience` and `community_member_daily_experience`. If anything
fails, the events and the XP roll back together and the batch writer retries the
whole batch, so XP is awarded once. `ingest_flush` still reports `stored` as the
number of new `message_events` rows.

**Privacy.** The author's `username` is read from the message (never `globalName`,
avatar, member data or content) and written only to
`community_member_experience.username`. It is not stored in `message_events` and
not logged. There is no per-message XP record. The XP tables survive the raw-event
retention (they do not depend on `message_events`); daily XP rows are kept
indefinitely.

**Known limits.** Live Discord is untested for XP. Only recorded messages count:
nothing for periods when the bot was off or not installed, and no backfill.
Deleted messages keep their XP (deletions are not collected). The username updates
only when the member next earns XP. No role rewards.

## Intents and why

Exactly two, in `client.ts`:

- `Guilds`: `guildCreate` / `guildDelete` (installation tracking) and the guild
  cache.
- `GuildMessages`: `messageCreate` events.

Not requested, on purpose: `MessageContent`, `GuildMembers`, `GuildPresences`
(privileged intents, not needed; sending a message needs no intent, only the
Send Messages permission). Phase 6 changed neither the intents nor the invite
permissions: the author's username arrives with the message event itself. Without `MessageContent` Discord does not send
the text of ordinary messages to the bot at all, which backs the privacy rule
below. The message cache is disabled: messages are processed as they arrive and
never retained.

## What is stored

One row per accepted message in `message_events`, exactly these fields:

| Field              | Meaning                                        |
| ------------------ | ---------------------------------------------- |
| `discordMessageId` | Message id (unique, so resends are idempotent) |
| `discordGuildId`   | Server id                                      |
| `discordChannelId` | Channel id                                     |
| `authorDiscordId`  | Author's user id                               |
| `occurredAt`       | When the message was created on Discord        |
| `communityId`      | The NEXUS community of that server             |
| `id`, `createdAt`  | Row id and when NEXUS stored it                |

On `communities`: `bot_connected_at` (start of collection for the current
installation), `bot_last_seen_at` (last heartbeat), and `analytics_finalized_through`
/ `analytics_aggregated_at` (the aggregation watermark and its last run, written by
the analytics job).

Derived, still metadata only (Phase 4): `community_daily_activity` and
`channel_daily_activity` (message count and distinct authors per UTC day, no author
ids; kept indefinitely) and `discord_channels` (channel id, name, type, deleted
flag and, since Phase 5, `bot_can_send`, a yes/no/unknown for the bot's own
permission; no topics). Raw `message_events` older than
`MESSAGE_EVENT_RETENTION_DAYS` are deleted once their daily totals are verified.

Phase 5 adds `automation_rules` (written by the web: the admin's rule, including the
fixed text to post) and `automation_executions` (written by the bot: one row per
rule and UTC day with status, attempts, the trigger count, the target channel id,
the posted message id and an error code). Message content that users send is still
never read or stored.

Phase 6 adds three tables, none of them message content:
`community_engagement_settings` (written by the web: XP on/off, XP per message,
cooldown, daily cap, `enabled_at`), `community_member_experience` (written by the
bot: per member `total_xp`, `last_awarded_at` and the Discord **username** as a
display snapshot) and `community_member_daily_experience` (written by the bot: XP
and award count per member and UTC day). Rows exist only for members who earned
XP while XP was on. `message_events` itself still has no username.

## What is NOT collected

- Message **content**, embeds, attachments, components, stickers.
- Profile data beyond the author's Discord username (no display name, avatar or
  member object), and the username only for communities with XP on.
- Mentions, reactions, edits, deletions.
- Member lists, roles, presences, voice activity.
- **History before installation**: only messages created while the bot is
  running are seen. Messages sent while it is off are never recorded.
- Direct messages, bot authors, webhooks and system messages (ignored).
- Servers that are not allowlisted, or that have no NEXUS community.
- Joins, leaves and member lists (no `GuildMembers` intent), so no member growth,
  churn or retention cohorts.
- Messages older than the retention cutoff (refused as `too_old`).

Logs follow the same rule: counts, reasons and allowlisted server ids only.
Tokens, credentialed URLs and sensitive keys are scrubbed.

## Allowlist: which server ids

`DISCORD_GUILD_ALLOWLIST` is the list of servers the bot may process. It fails
closed: if it is empty, nothing is stored.

To get a server id (for the test server "CAPTURAS"): Discord **User Settings ->
Advanced -> Developer Mode** on, then right-click the server icon -> **Copy
Server ID**. The Overview also prints the id in the install steps. Put it in
`.env`:

```
DISCORD_GUILD_ALLOWLIST=123456789012345678
```

A server also needs a NEXUS community: sign in to the web app and select the
server first. The bot never creates communities.

## Invite with minimal permissions

On the Overview of a community whose bot is not installed, **Invite bot** opens:

```
https://discord.com/oauth2/authorize?client_id=<AUTH_DISCORD_ID>&scope=bot&permissions=3072&guild_id=<server id>&disable_guild_select=true
```

- `scope=bot` only (no `applications.commands`).
- `permissions=3072` is **View Channels** (bit `1 << 10` = 1024) plus **Send
  Messages** (bit `1 << 11` = 2048) and nothing else: no Manage \*, no
  Administrator. The Gateway only delivers message events for channels the bot can
  see; Send Messages is used only by automation rules, and those messages never
  mention anyone. Until Phase 4 the value was 1024.
- The link pre-selects the server and locks the picker. It contains no secret.
- **Servers that already have the bot do not gain Send Messages** because the link
  changed. To enable automations there, either open the invite link again
  (`/automations` has a **Re-authorize the bot** button) and authorize it, or give
  the NEXUS bot role Send Messages in Server Settings -> Roles. A channel
  permission override can still deny it per channel.

Opening or approving the link does not mark anything as installed. Installation
is confirmed by the bot itself when it sees the server on the Gateway.

## Start and stop

```bash
npm run bot:dev     # tsx watch: restarts on source changes
npm run bot:start   # tsx, no watch
```

Stop with **Ctrl+C**. SIGINT and SIGTERM trigger one graceful shutdown: stop the
heartbeat, flush the buffered messages (5 s timeout), destroy the client,
disconnect the database. A second signal exits immediately. (`bot:dev` also
restarts the process when you edit bot code, so use `bot:start` when you want to
observe a clean Ctrl+C shutdown.)

## What to expect in the logs

JSON lines on stdout, one object per line (`level`, `event`, fields):

| Event                             | When                                                                                      |
| --------------------------------- | ----------------------------------------------------------------------------------------- |
| `bot_starting`                    | Configuration is valid; lists the allowlisted server ids.                                 |
| `gateway_ready`                   | Logged in; `guilds` = servers the bot is in.                                              |
| `reconcile_done`                  | After `ready`: `present`, `newlyConnected`, `absent`, `cleared`, `ignoredGuilds`.         |
| `bot_connected`                   | Installation confirmed for a server (`firstConnection: true` the first time).             |
| `ingest_flush`                    | A batch was written: `stored`, `skipped` (duplicates) and `rejected` (counts per reason). |
| `bot_disconnected`                | The bot was removed from a server (`cleared: true`).                                      |
| `analytics_run_started`           | A maintenance pass begins; `communities` = how many it will visit.                        |
| `analytics_run_finished`          | The pass ended: `communities`, `failed`, `daysAggregated`, `rowsDeleted`, `durationMs`.   |
| `analytics_community_failed`      | One community's aggregation or retention threw (`stage`); the others continue.            |
| `retention_purged`                | Raw events were deleted for a community (`deleted`).                                      |
| `retention_skipped`               | Verification failed (`reason`, `mismatchedDays`, `missingAggregates`); nothing deleted.   |
| `channels_synced`                 | A guild's channel labels were upserted (`channels` = how many).                           |
| `channel_sync_failed` and similar | Channel metadata could not be written; counts and analytics are unaffected.               |
| `automation_run_started`          | An evaluator pass begins; `communities` and `rules` it will visit.                        |
| `automation_run_finished`         | The pass ended: `succeeded`, `failed`, `uncertain`, `errors`, `durationMs`.               |
| `automation_executed`             | A rule was sent or failed: `ruleId`, `communityId`, `status`, `errorCode`, `attempts`.    |
| `automation_rule_invalid`         | A rule's saved config fails validation; skipped, nothing sent (`ruleId`, `communityId`).  |
| `automation_rule_failed`          | Evaluating one rule threw (usually the database); the others continue, retried next pass. |
| `automation_stop_timeout`         | Shutdown gave up waiting for the pass in flight.                                          |
| `xp_settings_invalid`             | A community's XP settings are out of range or lack `enabled_at`; no XP (`communityId`).   |
| `shutdown_started` / `_complete`  | Graceful shutdown.                                                                        |

Heartbeats are logged at `debug` level, which is below the default `info`, so a
healthy heartbeat is silent. Failures show up as `heartbeat_failed` /
`heartbeat_skipped` warnings. The reliable way to see the heartbeat is the
Overview ("Last heartbeat").

## Heartbeat semantics

Every `BOT_HEARTBEAT_INTERVAL_MS` (default 60 s) the bot refreshes its community
cache, connects communities that appeared in NEXUS after startup and sets
`bot_last_seen_at = now` for the allowlisted communities it is present in. It
never writes "offline": the web app derives the status
(`src/lib/bot-status.ts`):

| Status          | Rule                                                                    |
| --------------- | ----------------------------------------------------------------------- |
| `not_installed` | `bot_connected_at` is null                                              |
| `online`        | Installed and the last heartbeat is at most **3 minutes** old           |
| `offline`       | Installed, but never beat or the last heartbeat is older than 3 minutes |

## Troubleshooting

- **`login_failed` with `reason: "token_invalid"` (TokenInvalid), exit code 1.**
  `DISCORD_BOT_TOKEN` is wrong or was reset. Copy a fresh token from the Bot
  page.
- **`config_invalid`, exit code 2.** The `problems` list names the variable (for
  example a malformed `DISCORD_GUILD_ALLOWLIST` entry by position). Values are
  never printed.
- **`processing_disabled`.** `DISCORD_GUILD_ALLOWLIST` is empty or missing. The
  bot logs in but stores nothing and writes no status.
- **`rejected: { guild_not_allowed: N }` in `ingest_flush`.** Messages arrived
  from a server that is not allowlisted. Add its id to the allowlist and restart.
- **`rejected: { no_community: N }`.** The server is allowlisted but has no NEXUS
  community. Sign in to NEXUS and select the server, then wait for the next
  heartbeat (or restart the bot).
- **`guild_without_community` at start.** Same cause as `no_community`.
- **The Overview stays "not installed".** The bot must be running, the server
  id must be in the allowlist and the community must exist. Check the logs for
  `bot_connected`.
- **No messages are counted.** The bot can only see channels where it has View
  Channels. Check channel permission overrides.
- **A rule never fires.** The rule must be enabled, the bot running and the server
  allowlisted and known to NEXUS; look for `automation_run_started` every minute.
  Only messages the bot recorded today (UTC) count, so check `ingest_flush` and
  that the number reaches the threshold (in the rule's channel, if it has a
  filter). A rule that already ran today does not run again until 00:00 UTC.
- **`automation_executed` with `MISSING_PERMISSIONS`.** The bot lacks View Channel or
  Send Messages in the target channel. If the bot was installed before Phase 5,
  re-authorize the invite link or give the NEXUS role Send Messages; also check the
  channel's permission overrides. This failure is not retryable: the day's
  execution stays `FAILED` and the rule is tried again on the next UTC day.
- **`GUILD_UNAVAILABLE`, `CHANNEL_NOT_FOUND`, `CHANNEL_NOT_IN_COMMUNITY`.** The
  server or channel is not in the bot's Gateway cache (outage, channel deleted, or
  the rule points to a channel of another server). Edit the rule and pick a
  channel from the list. `GUILD_UNAVAILABLE` is retried automatically.
- **`RATE_LIMITED`.** Discord told the bot to slow down; it retries on a later
  pass, at most 3 attempts.
- **An execution is `UNCERTAIN`.** Discord did not confirm (timeout, 5xx, or the
  bot stopped while sending). Look in the channel: if the message is there, choose
  **Mark as sent** in `/automations`; if not, **Allow a retry** (same UTC day only).
  It is never resent automatically.
- **`automation_rule_invalid`.** The saved JSON no longer matches the schema
  (edited by hand, or an old row). Open the rule in `/automations`, fix and save.
- **`channels_synced` is fine but the editor says "unknown" for the bot's
  permission.** `bot_can_send` is `NULL` until the bot's own member is cached; it
  heals on the next sync (at most 15 minutes) or after a role change.
- **Everything works but the page looks stale.** The Overview refreshes itself
  every 30 s; reload to force it.
- **`config_invalid` naming `MESSAGE_EVENT_RETENTION_DAYS`.** It must be an
  integer between 30 and 365.
- **`/analytics` says daily totals are catching up.** The bot has not aggregated
  yesterday yet (it is not running, or it failed). Numbers are still correct,
  because newer days are read from the raw events. Check for
  `analytics_community_failed` in the logs.
- **`retention_skipped` on every pass.** A day to be deleted has no matching daily
  total (`missingAggregates`) or the counts disagree. Raw data is kept; nothing is
  lost. Look at the community's rows in `community_daily_activity` and
  `channel_daily_activity` for that day (`npm run db:studio`).
- **Channels show as ids.** The bot has not synced that channel yet (it appears
  after the next pass) or it is not a message-bearing channel type.

## Manual test plan (server CAPTURAS)

Prerequisites: PostgreSQL up, migrations applied, `npm run dev` running, you
signed in to NEXUS with Discord, and `DISCORD_BOT_TOKEN` in `.env`.

1. Copy the CAPTURAS server id (Developer Mode -> right-click -> Copy Server ID)
   and put it in `DISCORD_GUILD_ALLOWLIST` in `.env`.
2. In NEXUS go to `/onboarding` and select CAPTURAS. The Overview shows "Bot not
   installed" and the **Invite bot** button.
3. Click **Invite bot**, choose nothing (the server is pre-selected), check that
   the permissions listed are View Channels and Send Messages (nothing else), and
   authorize. The Overview does not change yet: the link alone confirms nothing.
4. Run `npm run bot:start`. Expect `bot_starting`, `gateway_ready`,
   `reconcile_done` and `bot_connected` in the logs.
5. Within 30 s the Overview shows **Bot online**, "Installed (collecting since)"
   today and a recent "Last heartbeat". Metrics show 0 and "No messages recorded
   yet".
6. Send a message in a channel the bot can see. Within one batch (about 2 s) the
   log shows `ingest_flush` with `stored: 1`. The Overview (auto refresh, at most
   30 s) shows 1 recorded message, 1 in the last 24 h and 7 days, 1 active author
   and a row in Recent activity with your channel id and user id (no text).
7. Messages cannot be duplicated from Discord. Idempotency is covered by the
   automated tests; if the bot restarts and Discord re-delivers an event, it
   counts as `skipped`.
8. Stop the bot with Ctrl+C. The log shows `shutdown_started` and
   `shutdown_complete`. After 3 minutes without a heartbeat (or after the next
   refresh past that point) the Overview shows **Bot installed · offline** and
   keeps the numbers.
9. Start the bot again: it returns to **online**.
10. In Discord, kick the bot from CAPTURAS (Server Settings -> Members -> kick).
    The log shows `bot_disconnected` with `cleared: true` and the Overview goes
    back to **Bot not installed** with the install panel. Stored events remain in
    the database.
11. Analytics (Phase 4): start the bot again, send messages, and follow
    [Verifying it by hand](#verifying-it-by-hand). `/analytics` should show the
    messages from the last days with the channel names.

### Automations (Phase 5)

Same prerequisites, plus the bot installed in CAPTURAS and recording messages. The
bot is started by you, never by an agent.

1. Apply the migration (`npm run db:deploy`, migration `20261031000000_automations`)
   and **restart both `npm run dev` and the bot** so they load the new Prisma
   client.
2. Give the bot Send Messages: open **Re-authorize the bot** on `/automations`
   (or the invite link) and authorize, or give the NEXUS role Send Messages in
   Server Settings. Check the permissions Discord lists: View Channels and Send
   Messages only.
3. Start the web (`npm run dev`) and, in another terminal, the bot
   (`npm run bot:start`). Expect `automation_run_started` about once a minute.
4. In `/automations` create a rule with a threshold of 1 to 3, the text you want and
   a target channel from the list (the editor flags channels where the bot cannot
   post).
5. Send that many messages in CAPTURAS and wait up to 60 s. Expect
   `automation_executed` with `status: "SUCCEEDED"`, the message in the target
   channel, and a `SUCCEEDED` row in the history of `/automations`.
6. Check the message appears only in the selected channel and mentions nobody (put
   `@everyone` or a role mention in a test rule's text: it must show as plain text
   and ping no one).
7. Create a second rule with a threshold not reached yet and pause it, then send
   the messages: nothing is posted and no execution is created for it.
8. Send more messages the same UTC day: no second post for the first rule.
9. Deny Send Messages for the bot in the target channel with a channel permission
   override and use another rule (or wait for the next UTC day): the history shows
   `FAILED` with `MISSING_PERMISSIONS` and the bot posts nothing.
10. Check the bot logs for the whole run: no message text and no tokens, only
    ids, counts, statuses and error codes.

`UNCERTAIN` (timeouts, 5xx, a crash mid-send) cannot be provoked on demand; it is
covered by the automated tests only.

### XP and leaderboards (Phase 6)

Same prerequisites, plus the bot installed in CAPTURAS and recording messages. Test
only in CAPTURAS. You start the bot; an agent never does. You need an account that
is OWNER or ADMIN of the CAPTURAS community in NEXUS.

1. Apply the migration (`npm run db:deploy`, migration
   `20261204000000_engagement`; on the machine where you already ran it, nothing to
   do) and **restart both `npm run dev` and the bot** so they load the new Prisma
   client. Expect the usual `bot_starting`, `gateway_ready`, `bot_connected`.
2. Open `/leaderboard`. With no settings it says XP is off and the table is empty.
   Send a message in CAPTURAS: `ingest_flush` shows `stored: 1`, but no XP is
   awarded (XP is off).
3. As owner or admin, turn XP on in the settings form and save (for example 10 XP,
   60 s cooldown, 500 cap). The page says XP has counted since that time (UTC).
4. Send one message. Within one batch (about 2 s, then the page auto-refresh) your
   username appears with level 1 and 10 XP.
5. Send a second message less than 60 s after the first. No XP is added (cooldown).
   Wait 60 s or more and send another: +10 XP.
6. Check `/leaderboard` for **All time**, **Last 7 days** and **Last 30 days**. The
   last two show the XP of the period, and today's XP is included.
7. Optionally lower the daily cap to 100 and keep sending messages every minute:
   once 100 XP are reached that UTC day nothing more is added.
8. Check the bot logs of the run: no message text, no usernames, only ids, counts
   and error codes. An `xp_settings_invalid` line must not appear with normal
   settings.
9. Optionally inspect the tables (placeholders, use your own values):
   `docker exec nexus-postgres psql -U <user> -d nexus -c "SELECT author_discord_id, username, total_xp, last_awarded_at FROM community_member_experience"`
   and the same for `community_member_daily_experience` (`day`, `xp`, `awards`) and
   `community_engagement_settings` (`enabled`, `enabled_at`). `message_events` must
   have no username column.
10. As a plain member (not owner or admin), if you have one available, `/leaderboard`
    shows the table but no settings form.

Not provokable by hand: a rolled-back batch and two bot processes at once (both
covered by the integration tests). The 7- and 30-day windows move at 00:00 UTC; to
see that, check the 7-day figure again after the next UTC midnight.
