# NEXUS

NEXUS is a community management and analytics platform for Discord servers:
insights about growth and engagement, automations, XP and leaderboards, and
moderation tooling in one dashboard.

> **Status: Phase 7 - Moderation and NEXUS audit trail (implemented and tested,
> live check pending).** You can sign in with Discord, select a server you
> manage, invite the NEXUS bot to it and run the bot as a second process. The
> Overview shows the bot status (not installed / offline / online) and **real**
> message metrics, and `/analytics` shows daily messages and active authors, a
> channel table and an hour x weekday heatmap for 7, 30 or 90 days.
> `/automations` lets an owner or administrator create rules of the form "when
> the recorded messages of the UTC day reach N, post this fixed text in this
> channel", and `/leaderboard` ranks members by XP and level. New in Phase 7:
> `/moderation` lets an owner or administrator issue **warnings, timeouts and
> timeout removals** (the bot applies the timeouts through Discord), keeps a case
> history, and `/moderation/audit` shows **NEXUS's own append-only audit
> trail** of those actions and of the settings changes made in the dashboard.
> Moderators can read it but not act. Everything about activity is built only from
> message metadata the bot stores; message text is never read. The public
> **demo** at `/demo` is the only dashboard with generated sample data and says
> so. Phase 7 also upgraded Next.js to 16.5.0 for published security advisories
> (ADR-052). See [docs/PROJECT_PLAN.md](docs/PROJECT_PLAN.md) and
> [docs/PROGRESS.md](docs/PROGRESS.md) for exactly what has and has not been
> verified: agents never start the live bot, so a real timeout in a real server,
> XP, automations and the Phase 4 aggregation still need the manual checks in the
> [bot README](src/bot/README.md#manual-test-plan-server-capturas). **NEXUS is not
> production-ready.**

## Stack

Next.js 16 (App Router) - React 19 - TypeScript (strict) - Tailwind CSS v4 -
shadcn/ui - Recharts - Geist (self-hosted) - Zod - Auth.js v5 - Prisma 7 +
PostgreSQL - discord.js 14 (bot process, run with tsx) - Vitest - ESLint +
Prettier.

## Prerequisites

- Node.js 24 (see `.nvmrc`) and npm 11+
- Docker with Compose v2 (for the local PostgreSQL database)
- A Discord account, to create the OAuth2 application (see below)

## Getting started

```bash
npm install                 # also runs `prisma generate` (postinstall)
cp .env.example .env        # dev-only placeholder values
npm run db:up               # start PostgreSQL in Docker
npm run db:deploy           # apply migrations
# ... create the Discord application and fill in .env (next section) ...
npm run dev                 # http://localhost:3000
```

To collect real activity, run the bot as a **second process** in another terminal
(see [Running the bot](#running-the-bot)):

```bash
npm run bot:dev             # needs DISCORD_BOT_TOKEN and DISCORD_GUILD_ALLOWLIST
```

Without the Discord variables the app still runs: `/demo` works, `/login` says
sign-in is not configured, and every protected page redirects to it. `npm run
build` and `npm test` need neither a database nor Discord credentials.

### Discord application setup

Sign-in needs an OAuth2 application you own. Step by step, in the
[Discord Developer Portal](https://discord.com/developers/applications):

1. Click **New Application**, name it (for example "NEXUS (dev)") and accept the
   terms.
2. Open **OAuth2** in the sidebar.
3. Copy the **Client ID** into `AUTH_DISCORD_ID`.
4. Click **Reset Secret**, copy the **Client Secret** into `AUTH_DISCORD_SECRET`
   (it is shown once; never commit it).
5. Under **Redirects**, add exactly
   `http://localhost:3000/api/auth/callback/discord` and save. Discord matches
   the URL exactly: same scheme, host, port and path, no trailing slash. For
   another host or port add that URL too.
6. Generate the session secret and put it in `AUTH_SECRET`:
   `npx auth secret` (it may write to `.env.local`, which Next.js also reads) or
   `openssl rand -base64 33`.
7. Restart `npm run dev` so the new variables are loaded.

You do not need to select scopes in the portal: the app requests them per
sign-in. NEXUS asks for exactly two:

| Scope      | Why                                                                                      |
| ---------- | ---------------------------------------------------------------------------------------- |
| `identify` | Your user id, username and avatar, to create your NEXUS account.                         |
| `guilds`   | The servers you belong to and your permissions in them, to find the ones you can manage. |

There is no `email` scope: NEXUS never learns your email address. See
[ADR-017](docs/DECISIONS.md#adr-017).

## Environment variables

Copy `.env.example` to `.env`. `.env` is gitignored; never commit secrets.

| Variable                                              | Required | Used by                     | Notes                                                                                                   |
| ----------------------------------------------------- | -------- | --------------------------- | ------------------------------------------------------------------------------------------------------- |
| `DATABASE_URL`                                        | Yes (DB) | Prisma client, `prisma` CLI | `postgresql://` URL. Validated lazily on first DB use.                                                  |
| `POSTGRES_USER` / `POSTGRES_PASSWORD` / `POSTGRES_DB` | Compose  | `docker-compose.yml`        | Dev defaults exist; keep in sync with `DATABASE_URL`.                                                   |
| `POSTGRES_PORT`                                       | No       | `docker-compose.yml`        | Host port for PostgreSQL (default `5432`). Change it, and the port in `DATABASE_URL`, if 5432 is taken. |
| `AUTH_SECRET`                                         | For auth | Auth.js                     | Session/CSRF signing secret. Generate with `npx auth secret`.                                           |
| `AUTH_DISCORD_ID`                                     | For auth | Auth.js Discord provider    | OAuth2 Client ID.                                                                                       |
| `AUTH_DISCORD_SECRET`                                 | For auth | Auth.js Discord provider    | OAuth2 Client Secret.                                                                                   |
| `AUTH_URL`                                            | Prod     | Auth.js                     | Public URL of the app, e.g. `http://localhost:3000`. Alternative to `AUTH_TRUST_HOST`.                  |
| `AUTH_TRUST_HOST`                                     | Prod     | Auth.js                     | `true` to trust the `Host` header. Needed by `next start` even on localhost (see Troubleshooting).      |
| `NODE_EXTRA_CA_CERTS`                                 | Only if  | Node.js                     | Path to a CA bundle when something intercepts TLS (see Troubleshooting). Not an app variable.           |
| `DISCORD_BOT_TOKEN`                                   | For bot  | Bot process only            | Developer Portal -> Bot -> Reset Token. The web app never reads it.                                     |
| `DISCORD_GUILD_ALLOWLIST`                             | For bot  | Bot process only            | Comma-separated server ids the bot may process. Empty: the bot stores nothing.                          |
| `BOT_HEARTBEAT_INTERVAL_MS`                           | No       | Bot process only            | Heartbeat period in ms (default `60000`, 5000-120000). The web shows "offline" after 3 minutes.         |
| `MESSAGE_EVENT_RETENTION_DAYS`                        | No       | Bot process only            | Days of raw message events kept (default `30`, 30-365). Daily totals are kept; see Analytics below.     |

Sign-in counts as configured only when `AUTH_SECRET`, `AUTH_DISCORD_ID` and
`AUTH_DISCORD_SECRET` are all set. Auth.js trusts the host automatically in
development (`NODE_ENV` is not `production`), so `npm run dev` on localhost
needs neither `AUTH_URL` nor `AUTH_TRUST_HOST`.

## Scripts

| Script                                      | What it does                                             |
| ------------------------------------------- | -------------------------------------------------------- |
| `npm run dev` / `build` / `start`           | Next.js dev server / production build / serve build      |
| `npm run lint` / `lint:fix`                 | ESLint (flat config, `eslint-config-next`)               |
| `npm run typecheck`                         | `tsc --noEmit`                                           |
| `npm run format` / `format:check`           | Prettier (with Tailwind class sorting)                   |
| `npm test` / `test:watch` / `test:coverage` | Vitest                                                   |
| `npm run test:db`                           | Integration tests against the disposable `nexus_test` DB |
| `npm run check`                             | lint + typecheck + test (run before pushing)             |
| `npm run bot:dev`                           | Run the Discord bot with `tsx watch` (restarts on edits) |
| `npm run bot:start`                         | Run the Discord bot with `tsx` (no watch)                |
| `npm run db:up` / `db:down`                 | Start / stop the Compose PostgreSQL service              |
| `npm run db:generate`                       | `prisma generate` (also runs on `postinstall`)           |
| `npm run db:migrate`                        | `prisma migrate dev` (create + apply a migration)        |
| `npm run db:deploy`                         | `prisma migrate deploy` (apply committed migrations)     |
| `npm run db:studio`                         | Prisma Studio                                            |

## Running the bot

The bot is a separate Node process (`src/bot`), not started by `npm run dev`.
Local setup uses two terminals:

1. `npm run dev` - the web app.
2. `npm run bot:dev` - the bot. It needs `DISCORD_BOT_TOKEN` (Developer Portal ->
   your application -> **Bot** -> Reset Token), `DATABASE_URL` and
   `DISCORD_GUILD_ALLOWLIST` (the ids of the servers it may process).

On the Overview of a server, **Invite bot** opens Discord's authorize page with
three permissions, View Channels, Send Messages (only used by automations) and
Moderate Members (only used by moderation timeouts), and the server
pre-selected. The page then shows
the real state: _not installed_, _installed · offline_ or _online_ (a heartbeat
within the last 3 minutes), plus message counts and recent activity. The bot
stores only message id, channel id, author id and timestamp per message (plus the
author's username in the XP tables when a community turns XP on); see
[src/bot/README.md](src/bot/README.md) for exactly what is and is not collected,
troubleshooting and the manual test plan.

## Analytics

Phase 4 turns the stored events into daily numbers. The bot process (nothing
else) does two jobs for every allowlisted community, once at start and then every
15 minutes:

1. **Aggregation:** counts messages and distinct authors per UTC day, in total and
   per channel, into `community_daily_activity` and `channel_daily_activity`, and
   moves the community's watermark `analytics_finalized_through`. Today is never
   finalized.
2. **Retention:** after a successful aggregation, deletes raw `message_events`
   older than `MESSAGE_EVENT_RETENTION_DAYS` (default 30, at most 365), but only
   for days whose aggregate matches the raw rows. If anything does not match,
   nothing is deleted and `retention_skipped` is logged. Daily totals are never
   deleted.

The web reads days up to the watermark from the daily totals and later days from
the raw events, so a day is never counted twice and the numbers stay correct while
aggregation lags. All days and times are **UTC**. `/analytics?range=7|30|90`
(default 30) shows KPIs, two daily charts, a channel table, the heatmap (raw
events, at most 30 days) and the 25 latest events; per-channel distinct authors
are exact for 7 and 30 days and shown as "-" for 90. Channel names come from the
Gateway cache (no extra intent or REST call) and fall back to the id. The page
says it shows recorded activity, not the full Discord history: a day with zero
messages may mean the bot was offline. Decisions: ADR-032 to ADR-038 in
[docs/DECISIONS.md](docs/DECISIONS.md#adr-032); bot details in
[src/bot/README.md](src/bot/README.md#analytics-maintenance-phase-4).

## Automations

Phase 5 is a small rule engine. A rule has one **trigger** and one **action**:

- **Trigger, message threshold:** the messages NEXUS has _recorded_ in the current
  UTC day (`[00:00Z, next 00:00Z)`), in one channel or in the whole server, reach a
  number from 1 to 100000. Only recorded messages count: those the bot saw while it
  was running and could see the channel. It is not every message ever sent in
  Discord, and message text is never read.
- **Action, send a message:** the bot posts a fixed text (at most 2000
  characters, no templates) in a text or announcement channel of the same server.
  The message never pings anyone: user, role, `@everyone` and `@here` mentions are
  disabled.

A rule fires **at most once per UTC day**, also with several evaluators: the
execution key `<ruleId>:<YYYY-MM-DD>` is unique in PostgreSQL. Editing a rule does
not make it fire again the same day. The bot process (nothing else) evaluates all
enabled rules of its allowlisted servers once at start and then every 60 seconds,
and posts through the Discord Gateway client; the web only edits rules and reads
the history.

`/automations` is for owners and administrators of the selected server. It shows
how rules work, the bot permissions, the rule list (pause, edit, delete with a
second confirmation) and the latest 50 executions with their status:

| Status      | Meaning                                                                                                      |
| ----------- | ------------------------------------------------------------------------------------------------------------ |
| `PENDING`   | Claimed for today, not sent yet.                                                                             |
| `RUNNING`   | The send is in flight.                                                                                       |
| `SUCCEEDED` | Discord confirmed the message.                                                                               |
| `FAILED`    | Definitely not posted (for example missing permission). Some failures are retried, at most 3 attempts a day. |
| `UNCERTAIN` | Discord did not confirm (timeout, 5xx, bot stopped mid-send). Never resent automatically: an admin decides.  |

For an `UNCERTAIN` execution the administrator can **mark it as sent** or, only on
the same UTC day, **allow a retry**. On a past day only the resolution is recorded.

**Bot permission.** Automations need Send Messages (the invite link has asked for
it since Phase 5; Phase 7 added Moderate Members, see Moderation below, so the
current value is `permissions=1099511630848`). Servers where the bot was
installed earlier do **not** gain a permission because the link changed: open the
invite link again and authorize it, or give the NEXUS bot role Send Messages in
Server Settings. A channel permission override can still deny it; the execution then
fails with `MISSING_PERMISSIONS` and the history says so. Decisions: ADR-039 to
ADR-044 in [docs/DECISIONS.md](docs/DECISIONS.md#adr-039); bot details and the
manual test plan in [src/bot/README.md](src/bot/README.md#automations-phase-5).

## XP and leaderboards

Phase 6 lets a community reward activity. **XP is off by default.** An owner or
administrator turns it on in the settings form at the bottom of `/leaderboard` and
chooses three numbers:

| Setting        | Range        | Default | Meaning                                                        |
| -------------- | ------------ | ------- | -------------------------------------------------------------- |
| XP per message | 1 to 100     | 10      | XP for each message that earns.                                |
| Cooldown       | 10 to 3600 s | 60      | Minimum time between two awards to the same member.            |
| Daily XP cap   | 100 to 5000  | 500     | Most XP a member can earn per UTC day (the last award clamps). |

**What earns XP.** A message that the bot stores (the same recorded messages as
everywhere else: no bots, webhooks, system messages or DMs) earns XP if XP was on
when it was sent (turning XP on never grants XP for older messages), the member's
last award was at least the cooldown earlier (measured between message times, not
processing times; a message inside the cooldown earns nothing), and the member is
below the daily cap for that UTC day. A message delivered twice earns once. If
XP is switched off, nothing is earned; what members have is kept, and switching it
on again starts a new cutoff.

**Levels.** Total XP is stored and the level is derived: level N needs
100 x (N - 1)^2 total XP (level 2 at 100, level 3 at 400, level 4 at 900). Each
row shows the level, the XP to the next one and a progress bar.

**`/leaderboard`** is visible to every member of the selected server and shows
**All time**, **Last 7 days** and **Last 30 days**. The two periods add up the
daily XP of the last 7 or 30 UTC days, today included. Ties are ordered by Discord
id. 25 members per page, up to page 100. Only owners and administrators see the
settings form. Role rewards for levels and public leaderboards are not built.

**Privacy.** XP never reads message text. It stores totals per member and per day
(no list of which messages earned XP) and the member's Discord **username**, taken
from the message author, only to show names on the leaderboard (it is not in
`message_events` and not in logs). No avatars, display names or other profile data
are collected, and the bot's intents and permissions are unchanged.

XP is awarded by the bot in the same database transaction that stores the
messages, so a failed write never leaves XP without its message (or the reverse).
Decisions: ADR-045 to ADR-047 in [docs/DECISIONS.md](docs/DECISIONS.md#adr-045);
bot details and the manual test plan in
[src/bot/README.md](src/bot/README.md#xp-and-leaderboards-phase-6).

## Moderation and audit trail

Phase 7 adds `/moderation` for the selected server. **Owners and administrators**
can act; **moderators** can view everything but not act; ordinary members get a
permission-denied page. The role comes from the NEXUS membership, checked on the
server for every page and action.

**Supported actions (and nothing else):**

| Action             | What happens                                                                                                                                          |
| ------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Warning**        | Recorded as a case. Nothing is sent to Discord and the member is not messaged. The bot only confirms the user is a member, so the bot must be online. |
| **Timeout**        | The bot sets Discord's communication timeout (60 seconds to 28 days) with a second confirmation step.                                                 |
| **Remove timeout** | The bot clears the timeout. If the member is not timed out it succeeds without sending anything to Discord.                                           |

There is **no** ban, kick, role change, message deletion, content moderation,
direct message to the target or member search. You identify the member by their
Discord **user id**: turn on Developer Mode (User Settings -> Advanced), then
right-click the member -> Copy User ID. Every request needs a reason (3 to 512
characters), which also goes into Discord's own audit log as
`NEXUS case <id>: <reason>` for timeouts.

**Case lifecycle.** The web app writes a case as `PENDING`; the bot (every 5
seconds, only when the server is in `DISCORD_GUILD_ALLOWLIST`) claims it and
checks, before any Discord write, that the bot has Moderate Members, the user is
a member, the member is not the server owner or an Administrator, and the bot's
highest role is above the member's. The outcome is one of:

| Status      | Meaning                                                                                                                                                        |
| ----------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `PENDING`   | Queued. If the bot does not start it within 10 minutes it fails with `REQUEST_EXPIRED` and is never executed.                                                  |
| `RUNNING`   | The bot is applying it.                                                                                                                                        |
| `SUCCEEDED` | Done (or, for a removal, nothing needed doing).                                                                                                                |
| `FAILED`    | Definitely not applied; the case shows a stable error code. Rate-limit and unreachable-server failures are retried (30 s apart, 3 attempts); the rest are not. |
| `UNCERTAIN` | Discord did not confirm (timeout, 5xx) or the bot stopped mid-write. **Never re-executed automatically.**                                                      |

For an `UNCERTAIN` case the bot first does one **read-only** check of the member
and settles the case if it can tell; otherwise an owner or administrator chooses
**Applied** or **Not applied** on the case page, and can then submit a new request.
Resubmitting the same form is safe (one case), and a second timeout or removal
for a member who already has one in flight is refused.

**Bot permission and hierarchy.** The invite link now also asks for **Moderate
Members** (`permissions=1099511630848` = View Channels + Send Messages + Moderate
Members). A server that already has the bot does not gain it: open **Re-authorize
the bot** again (or the invite link) and authorize, or give the NEXUS bot role
Moderate Members in Server Settings -> Roles. Discord also requires the bot's
role to be **above** the member's highest role (drag it up in the role list); the
server owner and members with Administrator cannot be timed out by anyone. The
Gateway intents are unchanged (`Guilds`, `GuildMessages`); there is no View Audit
Log permission and no `GuildModeration` or members intent.

**NEXUS audit trail.** `/moderation/audit` lists who did what in the dashboard:
every moderation request, result, resolution and correction, XP settings
changes, automation rule changes and resolutions (never the rule's message text),
and a community being connected. It is NEXUS's own record and is **not** Discord's
Audit Log: actions taken directly in Discord, or by other bots, are not in it.
The table is append-only (a database trigger rejects `UPDATE` and `DELETE`);
mistakes are fixed with a new event, such as a case correction note, never by
editing history. Limits: `TRUNCATE` and anyone with direct superuser access to the
database can still bypass the triggers, and a community that has audit events
cannot be deleted by cascade (NEXUS never deletes communities).

Decisions: ADR-048 to ADR-051 in [docs/DECISIONS.md](docs/DECISIONS.md#adr-048);
bot details and the manual test plan in
[src/bot/README.md](src/bot/README.md#moderation-phase-7).

## Database

PostgreSQL runs through `docker-compose.yml` (`postgres:17-alpine`, named
volume, healthcheck). Models: `User`, `Account` and `Session` (Auth.js),
`Community` and `CommunityMembership`, `MessageEvent` (bot activity), the
Phase 4 tables `CommunityDailyActivity`, `ChannelDailyActivity` and
`DiscordChannel`, the Phase 5 tables `AutomationRule` and
`AutomationExecution`, and the Phase 6 tables `CommunityEngagementSettings`,
`CommunityMemberExperience` and `CommunityMemberDailyExperience`, and the Phase 7
tables `ModerationCase` and `AuditEvent`; see
[docs/DECISIONS.md](docs/DECISIONS.md#adr-018),
[ADR-032](docs/DECISIONS.md#adr-032), [ADR-039](docs/DECISIONS.md#adr-039),
[ADR-045](docs/DECISIONS.md#adr-045) and [ADR-048](docs/DECISIONS.md#adr-048) for
the schema decisions.

```bash
npm run db:up                 # start PostgreSQL
npm run db:deploy             # apply committed migrations (safe: never resets)
npx prisma migrate status     # "Database schema is up to date!" when in sync
```

There are seven migrations: `20261028000000_init`, `20261028120000_auth`,
`20261029000000_bot_activity`, `20261030000000_analytics`,
`20261031000000_automations`, `20261204000000_engagement` and
`20261204120000_moderation` (all additive). Use `db:deploy` to apply them. `db:migrate` (`prisma migrate dev`)
is for creating a new migration while developing and may offer to reset a
database that has drifted: read its prompt before answering.

## Routes

| Route                                        | Access    | What it is                                                                                                                                                          |
| -------------------------------------------- | --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/login`                                     | Public    | Sign in with Discord; explains the scopes; link to the demo.                                                                                                        |
| `/demo`                                      | Public    | The sample-data dashboard (labelled "Demo data").                                                                                                                   |
| `/api/health`, `/api/ready`, `/api/auth/*`   | Public    | Liveness, readiness, Auth.js endpoints.                                                                                                                             |
| `/`                                          | Signed in | Bot status and real activity of your selected server (or a redirect to `/onboarding`).                                                                              |
| `/onboarding`                                | Signed in | Pick the server to manage.                                                                                                                                          |
| `/analytics`                                 | Signed in | Real analytics of your selected server; `?range=7`, `30` or `90`.                                                                                                   |
| `/automations`                               | Signed in | Rules, editor and execution history; owners and administrators only.                                                                                                |
| `/automations/new`, `/automations/[id]/edit` | Signed in | Create or edit a rule (same access).                                                                                                                                |
| `/leaderboard`                               | Signed in | XP ranking of your selected server (`?period=lifetime`, `7d`, `30d`; `?page=`); everyone in the server can view it, owners and administrators edit the XP settings. |
| `/moderation`                                | Signed in | Overview, create form and filtered case list. Owners and administrators act; moderators view; members are denied.                                                   |
| `/moderation/cases/[id]`                     | Signed in | One case: status, error, history, resolve an `UNCERTAIN` case, add a correction (same access).                                                                      |
| `/moderation/audit`                          | Signed in | NEXUS audit trail of the selected server (filters, 25 per page); owners, administrators and moderators.                                                             |
| `/settings`                                  | Signed in | "Coming soon" page naming the phase that delivers it.                                                                                                               |

Authorization is always checked on the server (`requireUser()` in each page and
action); see [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md#authentication-and-authorization).

## Health endpoints

- `GET /api/health` - liveness. Always `200 {"status":"ok",...}`; no database.
- `GET /api/ready` - readiness. Runs `SELECT 1`; `200` when reachable, `503
{"status":"unavailable"}` otherwise. Error details are never returned.

## Testing

`npm test` runs Vitest (`tests/` mirrors `src/`). Database-dependent code is
tested with an in-memory fake of the Prisma client (`tests/helpers/fake-db.ts`)
and Discord is never called: `fetch` is injected. Tests need no PostgreSQL and no
network. Component tests use jsdom and Testing Library; a test file opts in with
`// @vitest-environment jsdom` on its first line (the default environment is
Node).

The SQL (aggregation, retention, the raw queries, channel upserts, the automation
claim and state transitions, the rule/execution mutations, XP awarding and the
leaderboard queries) is also tested
against a real PostgreSQL. `npm run test:db` runs `tests/integration/*.int.test.ts`
against a disposable database `nexus_test`, never the dev database (its name
replaces the one in `DATABASE_URL`, or set `TEST_DATABASE_URL`). Create it once
inside the Compose container, then apply the migrations to it:

```bash
docker exec nexus-postgres psql -U nexus -d nexus -c "CREATE DATABASE nexus_test"
# DATABASE_URL pointing at nexus_test (same user, password and port):
DATABASE_URL="postgresql://<user>:<password>@localhost:<port>/nexus_test" npx prisma migrate deploy
npm run test:db
```

Adjust user, password and port to your `.env`. Without the database these suites
skip: plain `npm test` still needs no PostgreSQL.

## Design system

Dark-first, premium gaming look: near-black canvas, charcoal surfaces in
elevation steps, 1px borders, a restrained violet primary and a cyan data
accent. All tokens live in `src/app/globals.css` (shadcn naming: `background`,
`card`, `popover`, `primary`, `muted`, `border`, `chart-1..5`, `sidebar-*`,
plus NEXUS-specific `signal`, `success`, `danger`, `warning`). Components never
use literal colours. Fonts (Geist Sans and Geist Mono) are self-hosted by the
`geist` package, so the build needs no network. Numbers use tabular numerals.
shadcn components in use: button, card, badge, sheet, separator, skeleton,
avatar, chart, dropdown-menu. Details:
[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md#design-system-and-ui).

## App shell

`src/app/(app)/layout.tsx` wraps every page in the shell: skip link, fixed
sidebar (from `lg`), header (page title, the demo-data indicator on `/demo`
only, the account menu or a "Sign in" link, drawer menu button below `lg`) and
the `main` landmark. The nav comes from `src/config/navigation.ts`; Overview,
Analytics, Automations, Moderation (phase 7) and Leaderboard are available; any
section still marked `status: "soon"` (such as Settings) renders an honest "Coming
soon" page naming the roadmap phase that delivers it. On
`/demo` the Overview link points at `/demo`.

## Demo mode

`/demo` shows the dashboard (`src/features/dashboard/`) on deterministic
synthetic data: total and active members, messages, new members with
period-over-period change, a 90-day membership chart, a 30-day activity chart
and a recent-activity feed. The data has `source: "demo"` and a persistent "Demo
data - no Discord server connected" banner. Demo numbers are **never** shown for
a real community: `/` renders only real bot data (or the install steps).

## Troubleshooting

**A moderation case failed.** Open it in `/moderation`: the error code and
message say why. `MISSING_PERMISSIONS`: the bot lacks Moderate Members
(re-authorize it or give its role the permission). `ROLE_HIERARCHY`: move the
NEXUS bot role above the member's highest role. `TARGET_IS_OWNER` and
`TARGET_IS_ADMIN` cannot be changed. `REQUEST_EXPIRED`: the bot was offline for
10 minutes. An `UNCERTAIN` case needs a decision; see Moderation above and the
[bot README](src/bot/README.md#troubleshooting).

**An automation did not post.** Open the execution in `/automations`: its status
and message come from the error code. `MISSING_PERMISSIONS`: the bot lacks View
Channels or Send Messages in that channel (see Automations above: re-authorize the
invite or grant the role, and check channel overrides). Nothing is posted while
the bot is not running, and only recorded messages count towards the threshold.
More in the [bot README](src/bot/README.md#troubleshooting).

**Port 5432 is already in use** (`npm run db:up` fails to bind). Another
PostgreSQL is running. Set `POSTGRES_PORT=5433` in `.env` and change the port in
`DATABASE_URL` to match, then `npm run db:up` again.

**A page shows "We couldn't load this community's activity" right after a new
migration.** A `npm run dev` started before `prisma generate` keeps the old
Prisma client in memory (it is cached on `globalThis` across hot reloads), and
that client does not know the new tables or columns. Restart `npm run dev` (and
the bot) after every migration.

**`SELF_SIGNED_CERT_IN_CHAIN` (or `unable to get local issuer certificate`)
when signing in or listing servers.** Something between your machine and
discord.com (an antivirus with HTTPS scanning, a corporate proxy) re-signs TLS
traffic with its own root CA, which Node does not trust. The fix is outside the
code: export that root CA as a PEM file and start Node with
`NODE_EXTRA_CA_CERTS=C:\path\to\root-ca.pem`, for example
`NODE_EXTRA_CA_CERTS=/path/to/root-ca.pem npm run dev`. Do **not** disable
certificate verification (`NODE_TLS_REJECT_UNAUTHORIZED=0`): that removes the
protection the OAuth exchange and your tokens rely on.

**`UntrustedHost` (Auth.js error) with `npm start`.** In production mode Auth.js
refuses to guess the host, even on localhost. Set `AUTH_URL=http://localhost:3000`
(or `AUTH_TRUST_HOST=true`) in the environment of `next start`. `npm run dev`
does not need it.

**Discord says "Invalid OAuth2 redirect_uri".** The redirect in the Developer
Portal must match exactly `http://localhost:3000/api/auth/callback/discord`
(port included). If you run on another port, add that URL as well.

**`/login` says sign-in is not configured.** One of `AUTH_SECRET`,
`AUTH_DISCORD_ID`, `AUTH_DISCORD_SECRET` is missing or empty. Restart the server
after editing `.env`.

**The server list says "Reconnect your Discord account".** The stored Discord
authorization expired or was revoked. Use the button to sign in again.

## Current limitations

- The bot (`src/bot/`) records message metadata only. Joins, leaves, voice and
  reactions are not collected, so there is no member growth, churn or retention
  cohort analytics.
- The live bot has not been started by any automated check: the Gateway
  connection, heartbeat, invite flow, daily aggregation and retention against a
  real server are pending a manual run (see the bot README and
  [docs/PROGRESS.md](docs/PROGRESS.md)).
- Automations are an MVP and **have never posted to a real Discord server**: one
  trigger (recorded-message threshold per UTC day), one action (a fixed text, no
  mentions), at most one run per rule per day, 25 rules per community (the cap can
  be overshot by one or two under a race). Rules fire only while the bot runs. If
  the bot cannot record a send's result after posting, the execution turns
  `UNCERTAIN` after 5 minutes and the Discord message id is lost.
- Servers that installed the bot before Phase 5 must re-authorize it (or grant
  the role Send Messages) before automations can post, and servers that
  installed it before Phase 7 must do the same for Moderate Members before
  timeouts work.
- Moderation **has never been run against a real Discord server**. It supports
  warnings, timeouts and timeout removals only (no ban, kick, role or message
  actions, no content moderation, no DMs to the target, no member search: the
  target is a user id). Warnings need the bot online. The bot role must be above
  the target, and the owner and Administrators cannot be timed out. The audit
  trail contains only what NEXUS did; it is append-only through database
  triggers, which `TRUNCATE` or a database superuser can bypass.
- XP **has never been awarded in a real Discord server**. Only messages the bot
  records while XP is on count: no backfill, nothing earned while the bot is
  offline, and a deleted message keeps its XP. A member's username updates only
  the next time they earn XP. Daily XP rows are kept indefinitely (total XP and
  daily rows survive the 30-day raw-event deletion). Role rewards and public
  leaderboards are not built.
- Analytics show recorded activity only: messages sent while the bot was
  installed and running. A zero day may mean the bot was offline.
- Totals include everything stored for the community, including events from an
  earlier installation if the bot was removed and added again.
- Raw events older than the retention window are deleted by the bot; only the
  daily totals survive. Distinct authors over a range are not available beyond 30
  days, and the heatmap covers at most 30 days.
- The web side assumes the database session time zone is UTC (the Docker default)
  for raw timestamp comparisons.
- The real Discord round trip (consent, callback, token exchange, guild list,
  token refresh) has not been exercised against Discord; it is covered by tests
  with mocked responses only. See [docs/PROGRESS.md](docs/PROGRESS.md).
- Selecting a server re-checks your permission at that moment. A user who later
  loses Manage Server keeps their NEXUS membership until periodic
  re-verification exists (planned with the bot).
- Discord tokens are stored in plain text in the `accounts` table (Auth.js
  adapter default). Encrypting them at rest is **deferred** hardening, not done
  in Phase 7.
- `npm audit` still reports one moderate advisory (`effect` 3.20.0, pulled in
  by `@prisma/config` 7.10.1; a ReDoS in a schema helper). It only affects the
  Prisma CLI at development time and the only offered fix downgrades Prisma to 6
  (breaking), so it is left; see ADR-052.
- NEXUS is a development project and is **not production-ready**.
- No light theme and no automated accessibility audit.

## Project layout

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md). In short: `src/app` (thin
routes), `src/features/<name>` (feature modules), `src/components/{ui,layout,common}`,
`src/lib`, `src/server/{db,auth,discord,communities,activity,automations,engagement,moderation,audit}`, `src/bot` (the
bot process), `src/config`, `prisma/`, `tests/`.

## Documentation

- [Architecture](docs/ARCHITECTURE.md)
- [Project plan](docs/PROJECT_PLAN.md)
- [Decisions (ADRs)](docs/DECISIONS.md)
- [Progress](docs/PROGRESS.md)
