# Architecture

NEXUS is a single npm package (no workspaces) containing a Next.js web app and a
Discord bot process that share the same database.

## Directory layout

```
src/
  app/            Routes only (thin). Pages, layouts, route handlers.
    (app)/        Route group with the app shell layout
      (protected)/  Signed-in pages: / (Overview), /analytics, /automations
                    (+ new, [id]/edit), /leaderboard, /moderation (+ cases/[id],
                    audit), /onboarding, and the placeholder pages for sections
                    that are not built
      demo/         Public demo dashboard (sample data)
    login/        Public sign-in page
    api/auth/     Auth.js route handlers
    api/health/   Liveness probe
    api/ready/    Readiness probe (checks the database)
  components/
    ui/           shadcn/ui primitives (generated/owned code)
    layout/       App shell: sidebar, header, navigation
    common/       Shared building blocks: StatCard, ChartCard, EmptyState, ...
  features/<f>/   Feature modules: components, queries, types for one domain
                  (e.g. dashboard). Routes import from here.
  lib/            Shared, framework-agnostic utilities (cn, env, ...)
  server/db/      Prisma client singleton + DB helpers. server-only.
  server/auth/    Auth.js config, current-user helpers. server-only.
  server/discord/ Discord API client, token refresh, eligibility. server-only.
  server/communities/  Tenant-isolated community reads, selection, active cookie.
  server/activity/     Read side of the bot's data: the hybrid message queries,
                       the Overview and Analytics loaders. server-only.
  server/automations/  Rule and execution reads and writes for /automations:
                       access (OWNER/ADMIN), queries, mutations. server-only.
  server/engagement/   XP settings and the leaderboard for /leaderboard:
                       access (OWNER/ADMIN edit), queries, mutations. server-only.
  server/moderation/   Cases for /moderation: access (OWNER/ADMIN act,
                       MODERATOR views), queries, mutations. server-only.
  server/audit/        `recordAudit`, `userActor` and the audit-trail reads
                       for /moderation/audit. server-only.
  config/         Static app config (site name, nav, ...)
  generated/      Prisma client output. Gitignored; created by `prisma generate`.
  bot/            Discord bot process (own entrypoint, not part of Next.js)
prisma/           schema.prisma and migrations/
tests/            Vitest tests, mirroring src/ paths
docs/             Project documentation
```

## Layers and dependency rules

```
app (routes) -> features -> components, lib, server
components   -> lib            (never server/, never features/)
features     -> components, lib, server/* (server components/actions only)
server/*     -> lib (env), generated/prisma, other server/* (see below)
bot          -> server/db/prisma (the Prisma core), lib, generated/prisma
                (never app/, components/, server/db index, server/auth, next/*)
```

- Routes stay thin: parse input, call a feature function, render.
- Anything touching the database imports from `@/server/db`, which starts with
  `import "server-only"`, so a client component importing it fails the build.
- Path alias: `@/*` maps to `src/*`.

## Data flow (current)

```
Browser -> Next.js route (src/app) -> [feature code] -> server/* -> getDb() -> PostgreSQL
                                                          \-> Discord API (user's token)

Discord Gateway -> bot handlers -> bot services -> batch writer -> PostgreSQL
                                       \-> heartbeat / installation -> communities
                                       \-> aggregation / retention (every 15 min)
                                       \-> automation evaluator (every 60 s) -> Discord (channel.send)
                                       \-> XP awarding (same transaction as the insert)
                                       \-> moderation executor (every 5 s) -> Discord (member timeout)
```

Signed-in pages read the session, memberships and (onboarding only) Discord. The
public demo renders **demo data** from a feature-level fixture and reads nothing
but the session cookie in the header.

## Environment handling

`src/lib/env.ts` validates server variables with Zod, but **lazily**: `getEnv()`
parses `process.env` on first call and memoises it. Nothing validates at import
time, so `next build` and pages that never touch the database work without
`DATABASE_URL`. Error messages list variable names only, never values.

## Database access

- `getDb()` (`src/server/db/client.ts`) creates the Prisma client on first use
  with the `@prisma/adapter-pg` driver adapter (required by Prisma 7). In
  non-production it is cached on `globalThis` so hot reloads reuse one pool.
- `prisma.config.ts` holds CLI configuration (schema path, migrations path,
  datasource URL). It loads `.env` itself because Prisma 7 no longer does.
- The generated client lives in `src/generated/prisma` (gitignored,
  regenerated on `postinstall`).

## Health and readiness

| Endpoint          | Purpose   | Touches DB | Success                    | Failure                      |
| ----------------- | --------- | ---------- | -------------------------- | ---------------------------- |
| `GET /api/health` | Liveness  | No         | `200 {status:"ok",...}`    | n/a                          |
| `GET /api/ready`  | Readiness | `SELECT 1` | `200 {status:"ready",...}` | `503 {status:"unavailable"}` |

`pingDatabase()` applies a 2 s timeout and converts every failure (invalid env,
connection refused, timeout) into `false`, so the response never exposes
connection strings or driver errors. Both routes are `force-dynamic`.

## Authentication and authorization

Phase 2 adds Discord sign-in (Auth.js v5), community selection and the
protection model. Decisions: ADR-015 to ADR-024 in [DECISIONS.md](DECISIONS.md).

### Layering

```
app (routes) -> features/{auth,communities} -> server/{auth,communities,discord}
server/communities -> server/discord -> server/db
server/auth        -> server/db, lib/env
```

| Module                 | Responsibility                                                                                                                                                                                              |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `server/auth`          | Auth.js config (`config.ts`), `getCurrentUser()` / `requireUser()` (`user.ts`), the public session shape (`session.ts`), the profile mapper, the sign-in sync.                                              |
| `server/discord`       | Discord I/O with the user's own token: `api.ts` (guild list, Zod-validated, never throws), `tokens.ts` (refresh), `permissions.ts` (BigInt eligibility), `guilds.ts` (annotated eligible guilds), `cdn.ts`. |
| `server/communities`   | Tenant-isolated reads (`queries.ts`), `selectCommunity` (`select.ts`), the active-community cookie (`active.ts`).                                                                                           |
| `features/auth`        | `signInWithDiscordAction`, `signOutAction`, `redirect.ts` (same-site path guard), `login-errors.ts`, `UserMenu`, `HeaderAccount`, `DiscordSubmitButton`.                                                    |
| `features/communities` | `selectCommunityAction`, `switchActiveCommunityAction`, `OnboardingView`, `GuildCard`, `GuildSelectForm`, `CommunityOverview`.                                                                              |

All of `src/server/*` starts with `import "server-only"`; a client component that
imports it fails the build. Client components only ever receive plain display
data (a name, an image URL, community ids and names): never a token, a session
or an account row.

### Sign-in flow

```mermaid
sequenceDiagram
  participant B as Browser
  participant N as NEXUS (Next.js)
  participant D as Discord
  participant DB as PostgreSQL
  B->>N: POST signInWithDiscordAction (redirectTo, sanitised)
  N-->>B: 302 to Discord authorize (scope identify guilds, state, PKCE)
  B->>D: consent
  D-->>B: 302 /api/auth/callback/discord?code&state
  B->>N: GET callback
  N->>D: token exchange (server to server, PKCE verifier)
  D-->>N: access + refresh token
  N->>D: GET /users/@me (profile)
  N->>DB: upsert User + Account (tokens), create Session
  N-->>B: Set-Cookie session token (httpOnly), 302 to redirectTo
  B->>N: GET / with cookie
  N->>DB: session lookup (once per request)
  N-->>B: page for the user
```

The consent, callback, token exchange and profile fetch are Auth.js's; NEXUS adds
the `events.signIn` sync (refresh the stored tokens and the profile on every
sign-in, because Auth.js only does so on the first) and the whitelisted session
callback. The steps from the consent screen onward have **not** been exercised
against real Discord yet (see [PROGRESS.md](PROGRESS.md)).

### Session strategy

Database sessions (`session.strategy = "database"`, 30 days, `updateAge` 1 day).
The cookie holds only an opaque session token; the row lives in `sessions` and is
deleted on sign-out, so a session can be revoked server-side. The `session`
callback builds `{ user: { id, name, image }, expires }` from scratch (never a
spread of the adapter's objects). Cost: one indexed read per request,
deduplicated with React `cache`. `getCurrentUser()` and `requireUser()` call
`connection()` first so these routes are never prerendered.

### Discord token storage and refresh

Access and refresh tokens live in the `accounts` table (plain text, as the Auth.js
adapter does; encryption at rest is future hardening). They are read only by
`server/discord/tokens.ts`. `getValidDiscordAccessToken(userId)` refreshes 60
seconds before expiry, stores the rotated pair in one update, and on
`invalid_grant` re-reads the row in case a concurrent request already rotated it.
When nothing usable is left it answers `reauth_required` and the UI offers
"Reconnect Discord". Tokens are never logged, returned to components or put in
the session.

### Tenant isolation

A community is reachable only through a membership row of the signed-in user:
`listUserCommunities(userId)` and `getUserCommunity(userId, communityId)` are the
only read paths; there is no "get by id" without a user. `selectCommunity` trusts
nothing from the browser: it validates the id as a snowflake, re-fetches the
user's guilds from Discord and requires owner / Administrator / Manage Server,
then writes only the caller's own membership. `switchActiveCommunityAction` makes
no Discord call and accepts only ids found through the caller's memberships
(ADR-023).

### Active community cookie

`nexus_community` is httpOnly, `SameSite=Lax`, `Secure` in production, one year.
It is only a hint: `getActiveCommunity(userId)` re-validates it against the
memberships on every call (a forged or stale id is ignored) and falls back to the
most recently joined membership, then to null (which sends the user to
`/onboarding`).

### Route protection model

There is no `proxy.ts` (ADR-016): a proxy cannot check a database session without
a round trip per request, and a cookie-presence check would only be UX.

- Public: `/login`, `/demo`, `/api/health`, `/api/ready`, `/api/auth/*`.
- Protected: everything in `src/app/(app)/(protected)/` (`/`, `/analytics`,
  `/automations`, `/onboarding`, the three coming-soon pages). The group layout calls `requireUser()` as a first gate,
  but layouts are not re-rendered on client navigation, so **every protected page
  and every server action calls `requireUser()` itself**. When auth is not
  configured, `requireUser()` redirects to `/login?error=Configuration` (fail
  closed).
- `requireUser()` redirects to `/login`; `/login` redirects a signed-in user to
  `/`. Post-login destinations go through `safeRedirectPath` (same-site absolute
  paths only).
- Server actions are public POST endpoints: each re-checks the session and takes
  the user from it, never from form fields.

### Demo separation

`/demo` is the old dashboard on generated data, outside the protected group. It
is the only route that renders demo figures: `getDashboardData()` always returns
`source: "demo"`, the `DemoBanner` is part of that view, and `DemoIndicator`
(header badge) shows only when the pathname is `/demo` (ADR-022). A real
community's Overview (`CommunityOverview`) never receives or renders demo data; a
unit test asserts it contains no numbers and no "Demo data" text. Since Phase 3
the Overview shows real bot status and message counts from the bot's own tables,
and since Phase 4 `/analytics` shows real daily analytics; those are real, never
demo.

## Discord bot process

A long-running discord.js process in `src/bot/`, started separately from the web
server with `npm run bot:dev` / `bot:start` (`tsx`, ADR-026). Deploy it as a
second process or container from the same repo. The two processes share only the
database: the bot writes, the web reads, and neither calls the other.

### Data flow

```
Discord Gateway (intents Guilds + GuildMessages)
  -> handlers/    map discord.js objects to plain ids (no business logic)
  -> services/    allowlist, classify (keep 4 fields), ingestion, installation,
                  heartbeat; talk to a narrow BotRepository interface
  -> batch writer buffered, createMany skipDuplicates, retry with backoff
  -> PostgreSQL   message_events, communities.bot_connected_at / bot_last_seen_at
  -> src/server/activity (server-only)   counts, distinct authors, recent events
  -> Overview page (server component) -> CommunityOverview

bot maintenance (Phase 4, every 15 min, see "Analytics pipeline")
  message_events -> aggregation -> community_daily_activity / channel_daily_activity
                                   + communities.analytics_finalized_through (W)
                 -> retention (verified) -> deletes old raw rows
  Guilds cache   -> channel sync -> discord_channels (labels)
  -> src/server/activity (hybrid reads) -> /analytics and Overview

bot automations (Phase 5, every 60 s, see "Automation engine")
  automation_rules + message_events (today) -> evaluator -> automation_executions
                                            -> Gateway client -> channel.send
  /automations (src/server/automations) edits rules, reads executions

bot XP awarding (Phase 6, inside the batch insert, see "Engagement: XP and leaderboards")
  batch writer -> insertMessageEvents (one transaction)
                  message_events (new rows only) -> computeXpAwards
                  -> community_member_experience / community_member_daily_experience
  /leaderboard (src/server/engagement) reads both tables, admins edit
  community_engagement_settings

bot moderation (Phase 7, every 5 s, see "Moderation and audit trail")
  /moderation (src/server/moderation) -> moderation_cases (PENDING) + audit_events
  moderation_cases -> executor -> Discord REST (member read, timeout write)
                   -> moderation_cases (final status) + audit_events (same transaction)
  /moderation, /moderation/cases/[id], /moderation/audit read both tables
```

Metadata only: message id, guild id, channel id, author id and timestamp are
stored in `message_events`; content, embeds, attachments and mentions are never
read (ADR-027). Since Phase 6 the bot also reads the author's Discord
`username`, which goes only to the XP member snapshot (ADR-045).

### Database boundary

`src/server/db/prisma.ts` is a framework-agnostic Prisma core with no
`server-only` import. The web uses it through `src/server/db` (`getDb()`, which
adds `server-only` so client bundles cannot reach it); the bot imports the core
directly, because `server-only` throws in plain Node (ADR-025).

### ESLint boundaries

- Client components cannot import `@/server/**` at runtime (type imports are OK).
- `src/app`, `src/server` and `src/lib` cannot import `@/bot/**`.
- `src/bot/**` may import only `@/server/db/prisma` from the server tree, never
  `next/*`, Auth.js, `server-only` modules or UI code.

### Bot status model

The bot writes two timestamps and never an "offline" flag. `getBotStatus`
(`src/lib/bot-status.ts`, pure) derives the state at read time:

| State           | Rule                                                             |
| --------------- | ---------------------------------------------------------------- |
| `not_installed` | `botConnectedAt` is null (never seen, or removed from the guild) |
| `online`        | installed and `botLastSeenAt` at most 3 minutes old              |
| `offline`       | installed, and no heartbeat or an older one                      |

The Overview loader (`getOverviewData`, ADR-031) obtains the community only from
`getActiveCommunity(userId)`, then runs activity queries scoped to that id. A
browser-supplied community id is never used. Database errors become a typed
error state rendered by the page.

### Analytics pipeline

Phase 4 (ADR-032 to ADR-038). Two bot-side jobs and one read side, joined only by
the database. The central rule: with W = `communities.analytics_finalized_through`
(a UTC date, null = nothing finalized), days **<= W** are read **only** from the
aggregate tables and days **> W** (today included) **only** from raw
`message_events`. A day is never counted from both, so totals do not change when
W moves or when retention deletes raw rows of finalized days.

```mermaid
flowchart LR
  G[Gateway cache] -->|labels| CH[(discord_channels)]
  GW[messageCreate] -->|reject older than the cutoff: too_old| RAW[(message_events)]
  RAW --> AGG[aggregation]
  AGG --> DA[(community_daily_activity)]
  AGG --> CA[(channel_daily_activity)]
  AGG -->|moves| W[communities.analytics_finalized_through]
  DA --> RET[retention: verify, then delete]
  CA --> RET
  RET -->|deletes old rows| RAW
  DA -->|days <= W| WEB[server/activity]
  CA -->|days <= W| WEB
  RAW -->|days > W| WEB
  CH -->|names| WEB
  WEB --> P["/analytics and Overview"]
```

| Module (bot)                                       | Responsibility                                                                                                               |
| -------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `services/aggregation.ts`                          | One transaction per community under `pg_advisory_xact_lock`; catch-up after W, late-event recompute; upserts; moves W.       |
| `services/retention.ts`                            | Verify each deletable day, then delete in batches of 5000 (max 20 per run), same lock and transaction.                       |
| `services/analytics-maintenance.ts`                | Scheduler: `beforeRun` hook, then aggregation and retention per community; single-flight; `stop()` awaits the run in flight. |
| `services/channel-sync.ts`, `handlers/channels.ts` | `discord_channels` labels from the Gateway cache; channel and thread lifecycle events. No REST, no new intents.              |

Aggregation and retention are deliberately in the bot process: it is the only
writer, and nothing destructive runs in Next.js or at build time. Both take the
same advisory lock (`hashtext('nexus:analytics:' || communityId)`), so they can
never interleave. Retention deletes only `occurred_at < min(today - retentionDays,
W + 1 day)` and only when each such day's aggregate exists, is at least the raw
count and its channel rows add up exactly to it (otherwise `retention_skipped`);
ingestion refuses events older than the cutoff (`too_old`). Known edge: an event
for a day crossing the cutoff, accepted before midnight UTC and flushed after,
makes that day un-recomputable; retention keeps the data and keeps logging
`retention_skipped` for the community until it is fixed manually.

Read side (`src/server/activity`): `context.ts` (`loadActivity`: community from
`getActiveCommunity` only, bot status, W; skipped while the bot is not installed;
failures become `{ status: "error" }`), `queries.ts` (the SQL), `pure.ts` (merge,
share, heatmap grid and staleness helpers with no I/O), `analytics.ts` and
`overview.ts` (the two loaders). The UI is `src/features/analytics`; the route
`/analytics` validates `?range=7|30|90` with Zod (`src/lib/analytics-range.ts`).

| Metric                       | Definition                                                                                            |
| ---------------------------- | ----------------------------------------------------------------------------------------------------- |
| All-time messages            | `SUM(aggregates, day <= W)` + raw count since `W + 1 day` 00:00Z                                      |
| Last 24 hours                | raw `occurred_at > now - 24 h` (exclusive)                                                            |
| Last 7 days                  | today plus the 6 previous UTC days, hybrid count                                                      |
| Active authors (7 days)      | exact `COUNT(DISTINCT)` on raw over those 7 calendar days                                             |
| Daily series                 | per day from the aggregate if day <= W, else from raw; zero-filled in the UI only                     |
| Channel breakdown            | hybrid counts and share %; names from `discord_channels`, id as fallback                              |
| Distinct authors per channel | exact (raw) for 7 and 30 days; `null` ("-") for 90, because daily author counts cannot be added       |
| Heatmap                      | raw only, UTC, Monday first, at most 30 days                                                          |
| Stale note                   | after 01:00 UTC, W older than yesterday, or W / `aggregatedAt` null while raw older than today exists |

Numbers stay correct while stale, because days after W are read raw. Raw
timestamp parameters on the web side rely on the database session time zone being
UTC (the Docker default); the bot casts ISO strings to `timestamp` explicitly.
`MessageActivityChart` is shared with the demo through `dataKey` / `color` props;
`/demo` still renders only synthetic data.

### Automation engine

Phase 5 (ADR-039 to ADR-044). Rules are rows written by the web and executed by the
bot; the two processes meet only in the database, as before. The bot is the only
process that talks to Discord to send.

```mermaid
flowchart LR
  UI["/automations (OWNER, ADMIN)"] -->|create, edit, pause, delete| R[(automation_rules)]
  UI -->|mark as sent, allow retry| E[(automation_executions)]
  R --> EV[evaluator, every 60 s]
  M[(message_events, today UTC)] -->|count| EV
  EV -->|"claim: INSERT ... ON CONFLICT (idempotency_key)"| E
  EV -->|pre-checks: Gateway cache only| C[Gateway cache]
  EV -->|"channel.send, no mentions, REST retries 0"| D[Discord]
  D -->|message id or error| EV
  EV -->|SUCCEEDED, FAILED, UNCERTAIN| E
  E --> UI
```

| Module                                        | Responsibility                                                                                                                |
| --------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `lib/automations.ts`                          | Zod schemas, limits, `executionKey`, `MAX_SEND_ATTEMPTS`, error codes and their fixed texts. Shared by web and bot; pure.     |
| `bot/services/automation-evaluator.ts`        | Scheduler (60 s, single-flight, catch-up, awaited stop) and the per-rule flow; `decideExecution` is pure. Ports are injected. |
| `bot/services/automation-repository.ts`       | The only SQL: claim (`ON CONFLICT DO NOTHING`), conditional transitions, the message count. Stores no message text.           |
| `bot/handlers/automation-discord.ts`          | discord.js adapters: `createDiscordSender` (send + `classifySendError`), `createChannelAccess` (cache checks), `botCanSend`.  |
| `server/automations/*`                        | `access.ts` (OWNER/ADMIN), `queries.ts` (scoped reads, history of 50), `mutations.ts` (save, pause, delete, resolve).         |
| `features/automations`, `app/.../automations` | Page gate, rule list and form, execution history with status badges, resolve controls, info and permission panels.            |

Execution flow for one rule and one UTC day: parse the saved config with the shared
schemas (invalid: skip, `automation_rule_invalid`) -> `decideExecution` on today's
execution -> if none, count the recorded messages in `[00:00Z, 00:00Z + 1 day)`
(optional channel filter) and, at the threshold, **claim** the day -> pre-checks
(channel row of this community and not deleted; guild, channel, type and the bot's
View Channel + Send Messages from the Gateway cache) -> `PENDING -> RUNNING` only
while the rule is still enabled -> `channel.send` with `allowedMentions: { parse:
[] }` -> record `SUCCEEDED`, `FAILED` or `UNCERTAIN`.

State machine (one row per rule and UTC day, key `<ruleId>:<YYYY-MM-DD>`):

| From                        | To                   | When                                                                          |
| --------------------------- | -------------------- | ----------------------------------------------------------------------------- |
| (none)                      | `PENDING`            | threshold reached; the insert wins the unique key                             |
| `PENDING`                   | `RUNNING`            | rule still enabled; `attempts + 1`; the channel is the rule's current one     |
| `PENDING`                   | `FAILED`             | pre-send check failed (counts as an attempt) or rule paused (`RULE_DISABLED`) |
| `PENDING` (untouched 5 min) | `PENDING`            | a crash before sending: resumed by the next pass                              |
| `RUNNING`                   | `SUCCEEDED`          | Discord returned the message id                                               |
| `RUNNING`                   | `FAILED`             | Discord answered with a 4xx (429 is retryable)                                |
| `RUNNING`                   | `UNCERTAIN`          | 5xx, timeout or network error (`SEND_UNCONFIRMED`)                            |
| `RUNNING` (untouched 5 min) | `UNCERTAIN`          | a crash mid-send (`INTERRUPTED`)                                              |
| `FAILED` (retryable, < 3)   | `PENDING`            | a later pass, same UTC day                                                    |
| `UNCERTAIN`                 | `SUCCEEDED`          | an admin marks it as sent                                                     |
| `UNCERTAIN`                 | `FAILED` (retryable) | an admin allows a retry: same UTC day and fewer than 3 attempts only          |

Every arrow is one conditional statement (`WHERE id = ... AND status = ...`), so
overlapping passes, two bot processes or a restart cannot both win. `UNCERTAIN` is
never resent automatically.

Error classification (`classifySendError`) and the cache-only pre-checks are
tabulated in ADR-041. The bot client sets `rest.retries: 0` (a REST retry of
`send` could post twice) and `rest.rejectOnRateLimit: ["/channels/"]` (a 429
surfaces as a retryable `RATE_LIMITED` instead of sleeping inside the pass).

Web rules: the community comes only from `getActiveCommunity`; OWNER and ADMIN
only; every read and write is scoped by `{ id, communityId }`; channel ids are
accepted only if they are non-deleted `discord_channels` of the active community
(action channel type 0 or 5); the name is unique per community; at most 25 rules
(count-then-create: it may overshoot by one or two under a race, a documented
shortcut). The stored `error_message` is never shown; the text comes from the error
code. `discord_channels.bot_can_send` (computed on channel sync, re-synced on role
and own-member updates and every 15 minutes) only feeds a hint in the editor; the
bot re-checks before every send. Rules fire only for communities in the bot's
allowlisted cache.

Limits: only recorded messages count; `guild.members.me` must be cached under the
`Guilds` intent (not yet verified live); role-update bursts re-sync once each; the
25-rule race; and if the result cannot be recorded after a successful send, the
execution becomes `UNCERTAIN` after 5 minutes and the message id is lost.

### Engagement: XP and leaderboards

Phase 6 (ADR-045 to ADR-047). The bot awards XP while it stores messages; the web
reads the result and lets owners and administrators change the settings. The two
processes still meet only in the database. XP is **derived from the same stream
of recorded messages** and does not depend on `message_events` afterwards.

| Table                               | Row                          | Holds                                                                                           |
| ----------------------------------- | ---------------------------- | ----------------------------------------------------------------------------------------------- |
| `community_engagement_settings`     | one per community (optional) | `enabled`, `xp_per_message`, `cooldown_seconds`, `daily_xp_cap`, `enabled_at`. No row = XP off. |
| `community_member_experience`       | community + author id        | `username` snapshot, `total_xp`, `last_awarded_at`. Index for the lifetime ranking.             |
| `community_member_daily_experience` | community + author + UTC day | `xp` and `awards` of that day (daily cap, 7/30-day rankings). Index on `(community_id, day)`.   |

All three cascade with the community. `CHECK` constraints repeat the setting
ranges (XP per message 1-100, cooldown 10-3600 s, daily cap 100-5000) and keep
`total_xp`, `xp` and `awards` non-negative. The ranges, the defaults (off, 10, 60,
500), the level curve and the leaderboard windows live in `src/lib/engagement.ts`;
`src/lib/leaderboard-params.ts` parses `?period=` and `?page=`.

| Module                                        | Responsibility                                                                                                                       |
| --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| `lib/engagement.ts`                           | Zod settings schema, ranges, defaults, `xpForLevel`, `levelForXp`, periods and page size. Shared by web and bot; pure.               |
| `bot/services/xp.ts`                          | `computeXpAwards`: the awarding rules as a pure function (no I/O).                                                                   |
| `bot/services/repository.ts`                  | `insertMessageEvents`: one transaction that inserts the events and writes the XP (below).                                            |
| `server/engagement/*`                         | `access.ts` (OWNER/ADMIN may edit), `queries.ts` (lifetime and period pages), `mutations.ts` (save settings), `context.ts` (loader). |
| `features/leaderboard`, `app/.../leaderboard` | Page, period tabs, table with level and progress bar, settings form, loading skeleton.                                               |

**Awarding rules** (all must hold for one message): it was stored by this
transaction (a duplicate never earns XP); the community has an enabled settings
row that passes `engagementSettingsSchema` and has an `enabled_at`; the message's
`occurredAt` is at or after `enabled_at`; the member's cooldown has passed; the
UTC day's cap leaves room. An enabled row without `enabled_at`, or with values
outside the ranges, earns nothing and logs `xp_settings_invalid` (community id
only). The cooldown counts from the `occurredAt` of the member's last _awarded_
message: a message exactly `cooldown_seconds` later earns, a message inside the
cooldown or older than the last award earns nothing and does not move it. The
award is `min(xp_per_message, daily_xp_cap - XP already earned that UTC day)`,
using the UTC day of `occurredAt`. Events are processed sorted by
`(occurredAt, message id)` per member.

**Transaction.** `insertMessageEvents` runs one `$transaction` (timeout 15 s):
`createManyAndReturn` with `skipDuplicates` (explicit field mapping: the username
is not a `message_events` column and cannot leak into it) -> load the enabled
settings of the affected communities -> for each valid community, in sorted id
order, `pg_advisory_xact_lock(hashtext('nexus:xp:' || communityId))` -> load the
members' `last_awarded_at` and the (member, day) XP **after** the lock (one query
each, no per-event queries) -> `computeXpAwards` -> upserts (`increment` on
`total_xp`, `xp`, `awards`). It returns the number of inserted events, so the
batch writer is unchanged. Any failure rolls back the events and their XP
together; the batch writer retries the batch, the events are new again, and XP is
awarded once. The lock serializes concurrent batches or processes per community;
sorted order avoids deadlocks. Because the cooldown anchors on `occurredAt`, two
concurrent batches that commit in the reverse order of their messages can award
slightly less (the older message is then "out of order"), never more.

**Read side.** `/leaderboard` takes the community only from `getActiveCommunity`
(through `loadActivity`, so the bot status and install panel are reused); `period`
and `page` come from the URL and fall back to `lifetime` and 1. Lifetime reads
`community_member_experience` ordered by `total_xp DESC, author_discord_id ASC`.
7 and 30 days group `community_member_daily_experience` by member over the UTC
days from today minus (days - 1) through today (so today counts), ordered by the
sum `DESC` and the id `ASC`, followed by one query for the usernames and totals of
the members on the page. 25 rows per page, at most page 100, one extra row to
detect the next page, no N+1. Levels are computed from `total_xp` on read
(`levelForXp`: level, XP into the level, XP remaining, `progressPercent`);
nothing derived is stored. Everyone in the community may view; only OWNER and
ADMIN see the settings form, whose server action revalidates with the same schema
and sets `enabled_at = now` only on a false -> true change (kept while on, kept
when switched off).

**Privacy and retention.** The only new personal field is the Discord `username`
(`message.author.username`; never `globalName`, avatar, member data or content),
kept in the batch buffer and written only to `community_member_experience`. It is
never written to `message_events` and never logged. There is no per-message XP
ledger. The XP tables do not read or reference `message_events`, so the 30-day raw
deletion (ADR-034) leaves total XP and daily XP rows intact; daily XP rows are
kept indefinitely (known limit, one small row per active member per day). The
intents (`Guilds`, `GuildMessages`) did not change in Phase 6, and neither did the
invite permissions at that time (3072; Phase 7 later added Moderate Members, see
"Invite link").

Limits: only messages the bot records count (no backfill, nothing while the bot is
offline); a deleted Discord message keeps its XP; the username refreshes only the
next time the member earns XP; `saveEngagementSettings` reads then writes (a race
can only move `enabled_at` later); role rewards and public leaderboards are not
built. Not verified live yet: see [PROGRESS.md](PROGRESS.md) (Phase 6).

### Invite link

`buildBotInviteUrl` (`src/lib/discord-invite.ts`) builds the authorize URL on the
server from the public OAuth Client ID (`AUTH_DISCORD_ID`) and the community's
guild id, with `scope=bot` and `permissions=1099511630848`:
`BOT_INVITE_PERMISSIONS` = View Channel (1024) | Send Messages (2048) | Moderate
Members (`1 << 40`), taken from `PermissionFlagsBits` of `discord-api-types/v10`
(a bigint, sent as a decimal string, because bit 40 exceeds 32 bits). History: 1024
until Phase 4, 3072 in Phases 5 and 6 (ADR-043), 1099511630848 since Phase 7
(ADR-051). It is rendered as a plain link; installation is confirmed only by the
bot itself (ADR-029, ADR-043). Servers that already have the bot do not gain a
permission from a changed link: they must re-authorize or give the bot's role the
permission (Send Messages for automations, Moderate Members for timeouts). Nothing
else is requested: no Administrator, no Manage \*, no Kick/Ban, no View Audit Log.

### Moderation and audit trail

Phase 7. The web app queues moderation requests; the bot executes them. They
share only the database, like every other feature. Decisions: ADR-048 to ADR-051.

| Module                                                           | Responsibility                                                                                                                                                                 |
| ---------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `lib/moderation.ts`                                              | `moderationRequestSchema` (Zod), `sanitizeReason`, timeout presets and limits, `MAX_MODERATION_ATTEMPTS` (3), request TTL (10 min), error code texts. Pure.                    |
| `lib/audit.ts`                                                   | `AUDIT_ACTIONS` (action name to label), `auditEventData` (the row both processes insert: scalar metadata, at most 20 keys, strings at most 512). Pure.                         |
| `lib/moderation-params.ts`, `lib/audit-params.ts`                | Parse and clamp the list filters and pages from the URL (invalid means default).                                                                                               |
| `server/moderation/*`                                            | `access.ts`, scoped `queries.ts` (overview, list, case detail), `mutations.ts` (`createCase`, `resolveCase`, `addCorrection`).                                                 |
| `server/audit/*`                                                 | `recordAudit(input, db)` (pass the transaction client), `userActor` (Discord id and display name snapshot), `loadAuditPage`.                                                   |
| `bot/services/moderation-executor.ts`                            | Scheduler (5 s, single flight, awaited stop) and the per-case flow: pure rules (`checkMemberRules`, `wasApplied`, `discordReason`) and injected ports.                         |
| `bot/services/moderation-repository.ts`                          | The only SQL: candidate lists, conditional claims and completions, `recordTimeoutUntil`, `recordVerification`. Each completion writes its audit event in the same transaction. |
| `bot/handlers/moderation-discord.ts`                             | discord.js adapter: reads from the Gateway cache plus one REST member fetch, the single write (`disableCommunicationUntil` / `timeout(null)`), error classification.           |
| `features/moderation`, `features/audit`, `app/.../moderation/**` | Page gate, overview, create form with a confirmation step, case list and filters, case detail with resolve and correction forms, audit table.                                  |

**Access.** `canViewModeration` (OWNER, ADMIN, MODERATOR) opens every page;
`canManageModeration` (OWNER, ADMIN) is required to create a request, resolve an
`UNCERTAIN` case or add a correction. MEMBER is denied. The community always comes
from `getActiveCommunity(user.id)` on the server, and every query filters by that
community id, so another community's case id is simply "not found".

**Schema** (migration `20261204120000_moderation`, additive):

- `moderation_cases`: one row per request. Request fields (`community_id`,
  `request_id`, `action_type`, `target_discord_id`, `reason`, `duration_seconds`,
  `moderator_discord_id`, `moderator_name`, `created_at`) are immutable (trigger);
  outcome fields are `status`, `attempts`, `retryable`, `error_code`,
  `error_message`, `target_username`, `timeout_until`, `verified_at`,
  `resolved_at`, `resolved_by_id` and the timestamps. A `CHECK` bounds attempts,
  reason length (1 to 512) and requires `duration_seconds` (60 to 2,419,200)
  exactly for `TIMEOUT`. `UNIQUE (community_id, request_id)` makes a double submit
  one case. A partial unique index `moderation_cases_one_active_per_target` on
  `(community_id, target_discord_id)` where status is `PENDING` or `RUNNING` and
  the action is not `WARN` allows at most one in-flight timeout or removal per
  member.
- `audit_events`: append-only. A trigger rejects `UPDATE` and `DELETE`.
  `actor_user_id` has no foreign key, so deleting a user cannot rewrite history;
  the actor's Discord id and name are snapshots. `community_id` does cascade, so a
  community that has audit events cannot be deleted (NEXUS never deletes
  communities). `TRUNCATE` is not blocked (the integration tests rely on it) and
  a database superuser can drop the triggers: the guarantee is against
  application bugs and ordinary access, not against a hostile database owner.

**Lifecycle.**

| From                  | To          | Who and when                                                                                                                                |
| --------------------- | ----------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| (new)                 | `PENDING`   | Web, in one transaction with the `moderation.<action>.requested` audit event.                                                               |
| `PENDING`             | `RUNNING`   | Bot, conditional `updateMany` (count 0 means someone else claimed it); `attempts + 1`.                                                      |
| `PENDING` over 10 min | `FAILED`    | Bot: `REQUEST_EXPIRED`, never executed (the bot was offline).                                                                               |
| `FAILED` (retryable)  | `RUNNING`   | Bot, at least 30 s after the failure and below 3 attempts (`RATE_LIMITED`, `GUILD_UNAVAILABLE`); same conditional claim.                    |
| `RUNNING`             | `SUCCEEDED` | Bot, after the checks and the Discord write (a warning writes nothing to Discord).                                                          |
| `RUNNING`             | `FAILED`    | Bot: nothing was written, or Discord answered with a definite refusal (error code stored).                                                  |
| `RUNNING`             | `UNCERTAIN` | Bot: Discord did not answer (5xx or no response: `UNCONFIRMED`), or the case stayed `RUNNING` over 2 minutes (`INTERRUPTED`, process died). |
| `UNCERTAIN`           | `SUCCEEDED` | Bot read-back found it applied (`moderation.case.verified`), or an owner or administrator chose **Applied**.                                |
| `UNCERTAIN`           | `FAILED`    | An owner or administrator chose **Not applied** (not retryable; a new request is the way forward).                                          |

Every transition is a conditional update on the expected current status, so
overlapping passes, two bot processes or a restart cannot act twice. Each final
status and its audit event (`moderation.case.succeeded|failed|uncertain`, actor
BOT) commit in one transaction. The executor runs only when
`DISCORD_GUILD_ALLOWLIST` is set (it fails closed), takes at most 5 candidates per
pass, oldest first, and ignores servers outside the allowlist (`GUILD_NOT_ALLOWED`).
A `PENDING` case simply continues after a restart.

**Checks before any Discord write**, each mapped to a stable error code: the
saved row is revalidated (`INVALID_REQUEST`); the guild is cached and available
(`GUILD_UNAVAILABLE`, retryable); for timeouts the bot has Moderate Members
(`MISSING_PERMISSIONS`; a warning does not need it); the target is not the bot
(`TARGET_IS_BOT_SELF`); the member exists, read by REST `members.fetch` with
`force: true`, which needs no members intent (`MEMBER_NOT_FOUND`; a network error
here is a retryable `FAILED` because nothing was written); the member is not the
owner (`TARGET_IS_OWNER`) or an Administrator (`TARGET_IS_ADMIN`); the bot's
highest role is strictly above the member's (`ROLE_HIERARCHY`).

**The write and its errors.** `TIMEOUT` computes `until = now + duration`, stores
it in `timeout_until` **before** the PATCH (so a later read-back can compare), then
calls `disableCommunicationUntil(until, reason)`. `TIMEOUT_REMOVE` on a member who
is not timed out succeeds with outcome `already_not_timed_out` and sends nothing;
otherwise it calls `timeout(null, reason)`. The Discord audit-log reason is
`NEXUS case <id>: <reason>` (cut at 512 characters). Classification: 429 or a
rate-limit rejection is `RATE_LIMITED` (retryable); 403, code 50013 or 50001 is
`MISSING_PERMISSIONS`; 404 or code 10007 is `MEMBER_NOT_FOUND`; any other 4xx is
`DISCORD_ERROR`; a 5xx or no response is `UNCERTAIN` (`UNCONFIRMED`), never retried
automatically. Raw Discord responses are never stored.

**`UNCERTAIN` reconciliation.** The bot never re-executes an unconfirmed write. For
an unresolved, unverified `UNCERTAIN` timeout or removal it fetches the member once
(read-only): a timeout counts as applied when `communication_disabled_until` is
within 1 second of the stored `timeout_until` (no stored value means it cannot
verify), a removal when the member is not timed out. Applied turns the case
`SUCCEEDED`; anything else leaves it `UNCERTAIN` and sets `verified_at`. Both write
a `moderation.case.verified` event (metadata `applied`, `outcome`). The moderator's
**Applied** or **Not applied** choice is the final word: a conditional update
sets `resolved_at` and `resolved_by_id` and writes `moderation.case.resolved`.
Cases are never edited otherwise; a mistake is annotated with
`moderation.case.corrected` (a note on the audit trail only).

**Audit trail.** `audit_events` holds NEXUS's own record, not Discord's Audit Log.
The bot does not read Discord's log: there is no View Audit Log permission and no
`GuildModeration` intent, so actions taken directly in Discord or by other bots
are not in it. Actions written today:

| Action                                                                                             | Written by                                           | Metadata keys                                                                                  |
| -------------------------------------------------------------------------------------------------- | ---------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| `moderation.warn.requested`, `moderation.timeout.requested`, `moderation.timeout_remove.requested` | web (`createCase`, same transaction)                 | `actionType`, `targetDiscordId`, `durationSeconds`, `reason`                                   |
| `moderation.case.succeeded`, `moderation.case.failed`, `moderation.case.uncertain`                 | bot (with the status change)                         | `actionType`, `errorCode`, `outcome`                                                           |
| `moderation.case.verified`                                                                         | bot (read-back)                                      | `actionType`, `applied`, `outcome`                                                             |
| `moderation.case.resolved`, `moderation.case.corrected`                                            | web                                                  | `choice`, `actionType`; `note`, `actionType`                                                   |
| `xp.settings.updated`                                                                              | web (`saveEngagementSettings`)                       | `enabled`, `xpPerMessage`, `cooldownSeconds`, `dailyXpCap` and the `previous*` values          |
| `automation.rule.created`, `.updated`                                                              | web (`saveRule`)                                     | `name`, `enabled`, `threshold`, `triggerChannelId`, `actionChannelId` (never the message text) |
| `automation.rule.enabled`, `.disabled`, `.deleted`                                                 | web                                                  | `name`, `enabled`                                                                              |
| `automation.execution.resolved`                                                                    | web                                                  | `choice`, `outcome`, `ruleId`                                                                  |
| `community.connected`                                                                              | web (`selectCommunity`, only when something changed) | `guildId`, `role`, `previousRole`, `communityCreated`                                          |

Metadata values are scalars only. Moderation reasons and correction notes are
stored in the audit event and shown to owners, administrators and moderators of
that community, so they should not contain secrets. Bot logs carry case id,
community id, action, status and error code only: never the reason, usernames,
message content or tokens.

**Limits.** No ban, kick, role or message action; no content moderation or
auto-moderation; no direct message to the target; no member search (the target is a
user id, copied with Developer Mode); a warning needs the bot online because it
verifies membership; the bot's role must be above the target's. The case list is
limited to 100 pages of 25. Not verified against a real server yet: see
[PROGRESS.md](PROGRESS.md) (Phase 7).

## Why no monorepo

One deployable product, one team, one set of types. Workspaces would add
tooling and versioning overhead without a second consumer that needs an
independent package. If the bot or a shared SDK later needs independent
release cycles, `src/lib` and `src/server` can be extracted into packages then
(see ADR-002 in [DECISIONS.md](DECISIONS.md)).

## Design system and UI

- Tailwind v4 is configured in CSS (`src/app/globals.css`, `@theme inline`);
  there is no `tailwind.config.js`.
- shadcn/ui (`components.json`, `cn()` in `src/lib/utils.ts`); components are
  added with the shadcn CLI into `src/components/ui` and restyled through
  tokens, not per-use overrides. Added so far: button, card, badge, sheet,
  separator, skeleton, avatar, chart, dropdown-menu (written by hand in the shadcn style on `radix-ui`). Local edits to generated files: the CLI
  emitted `import { cn } from "cn"` (fixed to `@/lib/utils`), `transition-all`
  became `transition-colors`, `Card` lost its shadow and got tighter padding,
  `CardTitle` renders an `h2`.

### Tokens

Declared once as `oklch()` on `:root` in `globals.css` and mapped to Tailwind
colors in `@theme inline`. Dark is the default and only theme (`<html
class="dark">` keeps shadcn `dark:` variants active). To add light later,
override the same variables under `:root[data-theme="light"]`; components do
not change.

| Token                            | Value (oklch / hex)           | Role                                                 |
| -------------------------------- | ----------------------------- | ---------------------------------------------------- |
| `background`                     | 0.145 0.012 285 / #09090f     | page canvas (elevation 0)                            |
| `sidebar`                        | 0.165 0.013 285 / #0e0e14     | chrome beside the canvas (1)                         |
| `card`                           | 0.19 0.014 285 / #13131a      | panels (2)                                           |
| `popover`                        | 0.23 0.016 285 / #1c1c24      | floating layers: sheet, chart tooltip (3)            |
| `muted` / `secondary` / `accent` | 0.235-0.28 x 285              | control fills and hover inside panels (4)            |
| `foreground`                     | 0.97 0.004 285 / #f5f5f8      | text, 17:1 on card                                   |
| `muted-foreground`               | 0.72 0.02 285 / #a3a3b1       | secondary text, 7.4:1 on card                        |
| `primary`                        | 0.55 0.21 292 / #794ddf       | brand violet; white text on it is 5.1:1              |
| `ring`                           | 0.72 0.17 292 / #a88dff       | focus ring, 7.5:1 on canvas                          |
| `border` / `input`               | 0.30 / 0.34 x 285             | 1px lines                                            |
| `chart-1` / `chart-2`            | violet #a88fff / cyan #50d9ef | membership series / activity series                  |
| `chart-3..5`                     | green / amber / pink          | reserved for future series                           |
| `signal`                         | 0.82 0.12 210 / #50d9ef       | cyan data accent                                     |
| `success` / `danger` / `warning` | green / coral / amber         | positive change / negative change text / demo notice |
| `destructive`                    | 0.55 0.20 25 / #cc272e        | destructive fills                                    |

Radius base is `0.625rem`. Layout variables: `--header-height`,
`--sidebar-width`. Accent use is deliberately small: the active nav item has a
2px violet bar, and the primary fill appears on the brand mark, buttons and
the skip link. Motion is limited to state changes; a global
`prefers-reduced-motion` rule shortens all animation and transition durations.

### Typography

Geist Sans and Geist Mono from the `geist` npm package (loaded through
`next/font/local`, so no network at build). Base size is 15px for app density;
metrics are 30px semibold with `tabular-nums`. Headings have slight negative
letter-spacing and `text-wrap: balance`. Labels are sentence case, never
tracked capitals.

### App shell

`src/app/(app)/layout.tsx` renders `AppShell` (`src/components/layout`):

- `Sidebar` (fixed, `lg` and up) and `MobileNav` (a `Sheet` drawer behind a
  header button below `lg`, closing when a link is followed) share `Brand` and
  `SidebarNav`.
- `SidebarNav` is the only nav client component (needs `usePathname` for
  `aria-current="page"` and the active style); it imports `navigation` from
  `src/config/navigation.ts`, which is also the source for header titles
  (`HeaderTitle`), per-route `metadata` (`navMetadata(href)`) and the "Coming
  soon" pages (`ComingSoon`).
- `AppHeader`: page title as the page `h1`, `DemoIndicator` (client; only on
  `/demo`) and an `account` slot filled by the layout with `HeaderAccount`
  (`features/auth`): the `UserMenu` dropdown (avatar or initials, name, switch
  community when there is more than one, "Change community", "Sign out") when
  signed in, a "Sign in" link otherwise. The slot keeps `components/layout`
  free of server imports; `HeaderAccount` degrades to the signed-out view if the
  session store fails, so the demo always renders.
- `SidebarNav` links Overview to `/demo` (via `demoHref` in the nav config) while
  browsing the demo; the nav config stays the single source.
- Landmarks: skip link, `nav aria-label="Main"`, `header`, `main#main-content`.
  Main content is capped at `max-w-7xl` and centred; no horizontal scroll at
  360px.

Shared UI lives in `src/components/common`: `StatCard`, `ChartCard`,
`SrDataTable` (visually hidden data table), `EmptyState`, `ComingSoon`.

### Dashboard demo mode

`src/features/dashboard/`:

- `types.ts` - `DashboardData` (the contract; `source: "demo" | "live"`).
- `data/demo.ts` - `buildDemoDashboardData()`: pure and deterministic. Uses a
  seeded mulberry32 PRNG and a fixed reference date (`DEMO_END_DATE`), never
  `Date.now` or `Math.random`, so SSR, hydration and tests agree.
- `data/index.ts` - `getDashboardData()`: the only function the page calls. It
  still always returns demo data; the real analytics of Phase 4 do not go through
  it (see "Analytics pipeline").
- `lib/` - PRNG, delta math (`computeDelta`), chart helpers.
- `components/` - `DashboardView` (layout), `SummaryStats`, `GrowthCard`,
  `MessagesCard`, `ActivityFeed`, `DemoBanner`, `DashboardSkeleton`, and the
  two client chart components (Recharts via the shadcn `chart` primitive).
- Route files: `(app)/demo/page.tsx`, `loading.tsx` (skeleton),
  `error.tsx` (boundary using Next 16's `retry`). `(protected)/error.tsx` is the
  equivalent boundary for signed-in pages.

"Active members" means members who sent a message in the last 7 days. Deltas
compare the last 30 days with the 30 days before. Formatting helpers in
`src/lib/format.ts` fix the locale to en-US and the time zone to UTC.

Chart accessibility: each chart sits in a labelled region (`role="region"`,
`aria-labelledby` title, `aria-describedby` text summary), has a visually
hidden data table with the numbers, keeps Recharts' keyboard navigation
(`accessibilityLayer`) for tooltips, and the growth chart discloses that its
vertical axis does not start at zero. Change indicators combine icon, sign and
a screen-reader word, so colour is never the only signal.
