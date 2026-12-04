# Project plan

Phases are ordered by dependency. Each phase should leave `main` deployable and
`npm run check` green.

## Phase 1 - Technical foundation (done)

Next.js + TypeScript + Tailwind + shadcn setup, Prisma schema (User, Community,
CommunityMembership), Docker Compose PostgreSQL, env validation, health and
readiness endpoints, lint/format/test tooling, docs. UI work (design system,
app shell, dashboard with demo data) builds on this phase.

## Phase 2 - Discord OAuth2 and real communities (implemented, pending live Discord check)

Sign in with Discord (Auth.js v5, database sessions), `User`/`Account`/`Session`
rows, list the guilds a user can manage (owner, Administrator or Manage Server,
checked live), register a `Community` and the user's membership, an active-
community cookie and a community switcher, server-side route protection, the
onboarding UI and an honest "not connected" Overview. The sample-data dashboard
moved to the public `/demo`.

Status: the code, the migration and the UI states are done and tested with mocks;
the real Discord consent, callback, token exchange, guild fetch and token refresh
have **not** been run yet (see [PROGRESS.md](PROGRESS.md)). Phase 2 is closed once
a real sign-in and server selection have been completed on a machine that can
reach discord.com over verified TLS.

Out of Phase 2 on purpose: periodic re-verification of permissions
(`lastVerifiedAt` is recorded; the job belongs with the bot), encrypting stored
Discord tokens, role management inside NEXUS.

## Phase 3 - Bot process and message ingestion (implemented, pending live Discord check)

Separate bot process (`src/bot/`, `npm run bot:dev`) that records message
metadata (id, channel, author, timestamp; never content) for allowlisted servers
that exist in NEXUS, tracks installation (`botConnectedAt`) and liveness
(`botLastSeenAt`, heartbeat). The Overview's "Invite bot" is a real link (View
Channels only), and the page shows the bot status and real counts, active
authors and recent activity, refreshing every 30 s.

Status: code, migration and UI states are done and covered by mocked tests; the
live bot was **never started** by an agent. The Gateway connection, heartbeat,
invite and kick flows against a real server (CAPTURAS) are pending the manual
test plan in `src/bot/README.md`. Phase 3 is closed once that run passes.

Still out of Phase 3: joins, leaves, voice and reactions; retention and
aggregation; periodic permission re-verification; Settings content.

## Phase 4 - Analytics from real data (implemented, pending live check)

Daily rollups of the ingested events and the first real analytics page. The bot
aggregates `message_events` into per-community and per-channel UTC-day tables
(`community_daily_activity`, `channel_daily_activity`) and moves a per-community
watermark (`analytics_finalized_through`): days up to it are read from the
aggregates, later days from raw events, so nothing is counted twice. After a
verified aggregation the bot deletes raw events older than
`MESSAGE_EVENT_RETENTION_DAYS` (default 30, 30-365); the aggregates are kept.
A scheduler runs both jobs every 15 minutes, and channel names are synced from
the Gateway cache. `/analytics` shows KPIs, daily messages and distinct authors,
a channel table, an hour x weekday heatmap (UTC) and recent events for 7, 30 or
90 days; the Overview uses the same queries.

Status: code, migration `20261030000000_analytics` and UI states are done, with
mocked tests plus integration tests for a disposable PostgreSQL (`npm run
test:db`). What was actually run, including the live bot against CAPTURAS, is
recorded in [PROGRESS.md](PROGRESS.md). Phase 4 is closed once the live run
passes.

Out of Phase 4 on purpose: member growth, churn, joins and leaves, retention
cohorts (they need the `GuildMembers` privileged intent), message content,
encrypting stored Discord tokens, periodic permission re-verification.

## Phase 5 - Automations (implemented, pending live check)

First version of the rule engine, deliberately small. One trigger: the messages
NEXUS has recorded in the current UTC day reach a threshold (optionally in one
channel). One action: the bot posts a fixed text, with no mentions, in a text or
announcement channel. A rule fires at most once per rule per UTC day; the
database enforces it with a unique execution key, and a send Discord does not
confirm is marked `UNCERTAIN`, never resent automatically, and left to an
administrator. The bot evaluates enabled rules every 60 s, only for
allowlisted communities. `/automations` (owners and administrators only) has the
rule list, the editor and the latest 50 executions. The invite now also asks for
Send Messages (permissions `3072`); servers that already have the bot must
re-authorize it or grant the role that permission.

Status: code, migration `20261031000000_automations` and UI states are done, with
mocked tests plus integration tests for a disposable PostgreSQL (`npm run
test:db`). The live bot, and a real post in CAPTURAS, were **not** run by an agent;
see [PROGRESS.md](PROGRESS.md). Phase 5 is closed once the manual test plan in
`src/bot/README.md` passes.

Out of Phase 5 on purpose: other triggers (member joined, keyword, inactivity)
and actions (assign role), message templates, dry-run mode, counting messages that
were not recorded, encrypting stored Discord tokens, periodic permission
re-verification.

## Phase 6 - Engagement: XP, levels and leaderboards (implemented, pending live check)

Per-member XP earned from the messages NEXUS records, levels derived from total
XP and a leaderboard. Settings are per community and off by default: XP per
message (1 to 100, default 10), a cooldown between awards (10 to 3600 s, default 60) and a daily cap (100 to 5000 XP per UTC day, default 500). A message earns XP
only if the bot stored it in that very transaction (duplicates never do), XP was
on when it was sent (`enabledAt`: nothing is retroactive), the member's cooldown
has passed and the UTC day's cap is not reached. Level N needs 100 x (N - 1)^2
total XP. The awarding runs inside the transaction that inserts the message
events, so the events and their XP are stored together or not at all. `/leaderboard`
shows all time, last 7 days and last 30 days (UTC days, today included), 25
members per page, with level and progress; every member of the community can see
it and only owners and administrators change the settings. The bot additionally
reads the author's Discord username (never message text) and keeps it only as a
display snapshot in the XP table.

Status: code, migration `20261204000000_engagement` and UI states are done, with
mocked tests plus integration tests for a disposable PostgreSQL (`npm run
test:db`). The live bot and a real XP award in CAPTURAS were **not** run by an
agent; see [PROGRESS.md](PROGRESS.md). Phase 6 is closed once the manual test
plan in `src/bot/README.md` (XP and leaderboard) passes.

Out of Phase 6 on purpose: role rewards for levels, public (signed-out)
leaderboards, XP for anything but recorded messages (voice, reactions, joins),
backfilling XP from before XP was enabled, a per-message XP ledger, pruning old
daily XP rows, encrypting stored Discord tokens, periodic permission
re-verification.

## Phase 7 - Moderation and audit logs

Moderation actions (warn, timeout, kick, ban), case history, audit log of
actions taken from NEXUS and by the bot, permission-gated by community role.
(Moved from Phase 6 when engagement was built first.)

## Phase 8 - Optional AI insights

Summaries and recommendations over aggregated analytics (not raw messages by
default). Strictly opt-in per community; privacy review first.

## Out of scope (for now)

Billing and subscription plans, multi-tenant organisations beyond community
roles, and mobile apps.
