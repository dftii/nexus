# Progress

Last updated: 2026-12-04 (Phase 7: moderation and the NEXUS audit trail, plus the Next.js 16.5.0 security upgrade).

Legend used below: **verified** = a real command or a real run observed the
behaviour; **mocked** = covered by automated tests that replace Discord (and
sometimes the database) with fakes; **not verified** = never run.

## Phase 1 (done and verified)

| Item                                                      | Verification                                           |
| --------------------------------------------------------- | ------------------------------------------------------ |
| Dependencies install (0 audit vulnerabilities)            | `npm install`, `npm audit`                             |
| ESLint, TypeScript strict, Prettier clean                 | `npm run lint`, `typecheck`, `format:check`            |
| Production build without `DATABASE_URL` or auth variables | `npm run build`                                        |
| Prisma schema valid; client generates                     | `npx prisma validate`, `npm run db:generate`           |
| Compose file valid                                        | `docker compose config`                                |
| Tailwind utilities compiled into production CSS           | inspected built CSS                                    |
| Design system, app shell, demo dashboard                  | build + a manual look in a browser (desktop and 360px) |

## Phase 2

### Verified (observed against real services)

| Item                                                                                                                                                                                                                                                                                                                                                                                                                                                         | How                                                                                                                  |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------- |
| Both migrations (`20261028000000_init`, `20261028120000_auth`) apply to a live PostgreSQL; status "up to date"                                                                                                                                                                                                                                                                                                                                               | `docker compose` PostgreSQL, `prisma migrate deploy`, `prisma migrate status`                                        |
| `/api/ready` returns 200 against the live database                                                                                                                                                                                                                                                                                                                                                                                                           | `next start` + curl                                                                                                  |
| Session shape: a session row inserted with SQL is read by Auth.js and yields only `{ id, name, image }` + `expires`                                                                                                                                                                                                                                                                                                                                          | SQL insert + `next start` + a cookie                                                                                 |
| The OAuth redirect to Discord carries `scope=identify guilds`, `state` and PKCE (`code_challenge`, S256)                                                                                                                                                                                                                                                                                                                                                     | Observed the 302 `Location` from the sign-in action; no consent given                                                |
| Protected routes redirect to `/login` when signed out (and to `/login?error=Configuration` when auth is not configured)                                                                                                                                                                                                                                                                                                                                      | `next start` + curl on `/`, `/onboarding`, `/analytics`                                                              |
| `/login`, `/demo` (contains "Demo data"), `/api/health`, `/api/ready` return 200                                                                                                                                                                                                                                                                                                                                                                             | `next start` + curl                                                                                                  |
| UI with a SQL-seeded session: Overview "not connected" page for the selected community with no demo data or demo badge; header user menu (name, avatar initials); community switcher changes the active community; "Sign out" deletes the session and lands on `/login`; `/onboarding` shows the "Reconnect Discord" state for a user with no Discord account row; the user menu data in the page payload holds only name, image and community ids and names | Built-in browser pane against `next start` with a temporary user, two communities and a session (removed afterwards) |
| `/demo` as a visitor: "Sign in" link, Overview highlighted, "Demo data" badge and banner                                                                                                                                                                                                                                                                                                                                                                     | Same browser session                                                                                                 |

### Mocked (automated tests; Discord and, mostly, the database are replaced)

- Discord API client: guild list parsing, 401/403, 429 with `retry_after`, 5xx, timeouts, invalid payloads.
- Token refresh: expiry skew, rotation, `invalid_grant`, concurrent refresh.
- Eligibility rules (owner / Administrator / Manage Server, BigInt permissions).
- `selectCommunity`: snowflake validation, re-check against the guild list, idempotency, race retry, ownership and roles. Uses an in-memory fake of the Prisma client, **not** a real database.
- Tenant isolation of `listUserCommunities` / `getUserCommunity` / `getActiveCommunity` and of `switchActiveCommunityAction` (also in-memory fake).
- `requireUser`, the public session shape, the redirect-path guard, login error mapping.
- UI states: Overview (no community, not connected, connected placeholder, no demo data or numbers), onboarding (list with badges, Selected, empty, reconnect, rate limit with seconds, unavailable), the select form (pending state and every error code, "Sign in again"), the user menu (name, sign-out form, switcher, no tokens in props or DOM), `HeaderAccount` (only plain data reaches the client component; failure degrades to "Sign in"), `DemoIndicator` only on `/demo`, sidebar on the demo.

### Verified live with a real Discord application (2026-10-28, `npm run dev`)

- Consent screen, callback, token exchange and profile fetch: a real Discord account signed in and landed on `/onboarding`.
- The live guild list: three owned guilds rendered with real icons and "Owner" / "Not in NEXUS yet" badges.
- A real `selectCommunity` against PostgreSQL: one community (owner set, `bot_connected_at` null) and one `OWNER` membership with `last_verified_at`, then the honest "not connected" Overview.
- Database rows after sign-in: one user with `discord_id`, one Discord account with access and refresh tokens (server-side only), one live session.
- First attempt failed with `CallbackRouteError`: Discord sends `iss=https://discord.com` on the callback (RFC 9207) and Auth.js' built-in Discord provider declares no issuer, so the check ran against the `https://authjs.dev` fallback. Fixed by setting `issuer: "https://discord.com"` on the provider (regression test in `tests/server/auth/auth.test.ts`).
- The earlier `SELF_SIGNED_CERT_IN_CHAIN` seen from the agents' tooling was not reproducible from a normal shell on the development machine; Node reached discord.com with the genuine certificate chain. The README troubleshooting entry is kept for machines that do intercept TLS.

### Not verified

- A real token refresh (the Discord access token lasts about 7 days); covered by mocked tests only.
- The `P2002` race retry in `selectCommunity` against a real database (covered by tests with a fake client).
- Sign-in with a returning user (the `events.signIn` token and profile refresh) against a real database.
- Cookie behaviour in production mode over HTTPS (`Secure` flag).
- Keyboard and screen-reader behaviour of the user menu beyond what Radix provides and the Testing Library roles check; no axe/Lighthouse audit.
- The mobile layout of the new screens (onboarding, Overview, user menu) was not looked at in a browser.

### Automated checks

`npm test`: 284 tests passing (219 before the UI pass). `npm run lint`,
`typecheck`, `format:check`, `build`, `npx prisma validate` and `npx prisma
migrate status` are clean.

### Known gaps and follow-ups

- Permission re-verification of existing memberships (`lastVerifiedAt` is
  recorded, nothing reads it yet): with the bot, Phase 3.
- Discord tokens are stored in plain text in `accounts`; encrypt at rest.
- A visitor on `/demo` who clicks a "Soon" section is sent to `/login`.
- No light theme, no theme switcher.

## Phase 3

### Verified (a real command or run observed it)

| Item                                                                                                                    | How                                                                                            |
| ----------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| Migration `20261029000000_bot_activity` is applied; schema valid                                                        | `npx prisma migrate status`, `npx prisma validate`                                             |
| The `COUNT(DISTINCT author_discord_id)` raw query and the min/max aggregate run against the real PostgreSQL             | Read-only script with a non-existent community id (returns 0 / null); nothing written          |
| Lint, typecheck, format, tests and production build pass; unauthenticated smoke of `/login`, `/demo`, `/`, `/api/ready` | `npm run lint`, `typecheck`, `format:check`, `test`, `build`, `next start` on port 3141 + curl |

### Mocked (automated tests with fakes)

- Invite URL: exact parameters, `scope=bot`, `permissions=1024`, no secret, invalid ids give null.
- Activity queries: every query scoped to one community id, 24 h / 7 d windows, empty state, row mapping with no content field (Prisma client replaced by mocks).
- `getOverviewData`: uses only `getActiveCommunity`, null without a community, skips activity queries when not installed, typed error on database failure, never another community's id.
- Overview UI: not installed (invite link, steps, no metrics), invite disabled when auth is not configured, offline (heartbeat, metrics kept), online, empty events, recent list (ids in mono, no content), error state, no demo data.
- Auto refresh: 30 s interval, paused while the tab is hidden, one refresh on return, cleanup on unmount.
- Onboarding badges derived from the bot status; `getEligibleGuilds` returns `botStatus`.
- Bot services (first part of Phase 3): allowlist, classification, batch writer, installation, heartbeat, logger scrubbing, with an in-memory repository.

### Verified live against Discord (2026-10-28, test server CAPTURAS)

The developer started the bot with `npm run bot:start`; agents never started it.

- **Invite:** the Overview's Invite bot link installed the bot in CAPTURAS with the View Channels permission (the only one the link asked for at that time, `permissions=1024`); Discord listed it as offline until the process started.
- **Gateway and installation:** the bot connected, Discord showed it online and the Overview switched to "Bot online" with a fresh heartbeat (auto refresh, no reload).
- **Ingestion:** 8 messages sent in CAPTURAS were stored: 8 rows, 8 distinct message ids, 1 author. `message_events` has only `id`, `community_id`, `discord_message_id`, `discord_guild_id`, `discord_channel_id`, `author_discord_id`, `occurred_at`, `created_at`; no content column. The Overview showed the counts and the recent list.
- **Offline:** after the process stopped, the Overview showed "Bot installed · offline" once the last heartbeat was older than 3 minutes, keeping the recorded metrics.
- **Removal:** after kicking the bot and restarting the process, the ready-time reconcile cleared `bot_connected_at` and the Overview showed "Bot not installed" with the invite; the 8 events stayed in the database.

### Not verified

- A clean Ctrl+C shutdown (the process was stopped by closing its terminal) and the database retry path of the batch writer against a real outage.
- `guildCreate` while the bot is running (re-inviting while online) and `guildDelete` with a real outage (`available === false`).
- The Overview at mobile width with a real installed bot.

### Known gaps and follow-ups

- Counts include every stored event for the community, also from a previous installation of the bot (history is kept when the bot is removed).
- No retention or aggregation of `message_events` in this phase (done in Phase 4).
- `npm run bot:dev` uses `tsx watch`; use `bot:start` to observe a clean Ctrl+C shutdown.
- The `bot:dev` / `bot:start` scripts were missing from `package.json` when this part started and were added.

## Phase 4

Daily aggregation, raw-event retention and `/analytics`. Entries marked
**PENDING** have not been run or recorded yet; they are filled in from real
output, never assumed.

### Verified (a real command or run observed it)

| Item                                                                                                         | How                                                                                                                                                                                                                                                     |
| ------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Migration `20261030000000_analytics` applies (additive); schema valid; client generates                      | 2026-10-28: `npm run db:deploy` applied it to the dev DB, `prisma migrate diff` shows no drift, `prisma validate` OK                                                                                                                                    |
| Lint, typecheck, format, `npm test` (integration suites skipped) and production build pass                   | 2026-10-28: lint, typecheck, `npm test` (487 passed, 36 skipped, 3 runs) and `npm run build` pass; Prettier passes on every changed file (repo-wide `format:check` fails on this Windows checkout only because `core.autocrlf=true` turns LF into CRLF) |
| Integration tests pass against a real PostgreSQL (aggregation, retention, channels, the analytics read side) | 2026-10-28: `npm run test:db`, 4 files, 36 passed on `nexus_test`; Date parameters also checked under a non-UTC session (`America/New_York`) with Node in `Europe/Madrid`                                                                               |

Setting up `nexus_test` (once; the dev database is never touched):

```bash
docker exec nexus-postgres psql -U nexus -d nexus -c "CREATE DATABASE nexus_test"
DATABASE_URL="postgresql://<user>:<password>@localhost:<port>/nexus_test" npx prisma migrate deploy
npm run test:db
```

Use the user, password and port of your `.env` (`POSTGRES_PORT=5433` on some
machines). `tests/helpers/test-db.ts` derives the test URL from `DATABASE_URL` by
swapping the database name for `nexus_test` (or reads `TEST_DATABASE_URL`) and
truncates every table before each test.

### Mocked (automated tests with fakes)

- Bot scheduler (`tests/bot/analytics-maintenance.test.ts`): aggregate then purge per
  community, a failing community isolated and its retention skipped, a retention
  failure isolated, `retention_skipped` logged with counts only, single-flight,
  catch-up at start then every interval, `stop` awaiting the run in flight and
  giving up after its timeout, a failing `beforeRun` hook not blocking the run.
- Config and ingestion (`tests/bot/analytics-config-ingestion.test.ts`):
  `MESSAGE_EVENT_RETENTION_DAYS` default 30, bounds 30-365, no value echoed; events
  before the cutoff rejected as `too_old`, the cutoff itself accepted.
- Channel metadata (`tests/bot/channels.test.ts`): message-bearing channel types,
  only label fields copied, allowlist and community mapping, deletes, no throw on a
  database failure, intents still exactly `Guilds` + `GuildMessages`.
- Pure read helpers (`tests/server/activity/pure.test.ts`): range and `rawStart`,
  `mergeDaily` never reading a day from both sources, channel merge and shares,
  Monday-first heatmap, staleness with its 01:00 UTC grace.
- Loaders (`tests/server/activity/analytics.test.ts`, `overview.test.ts`,
  `queries.test.ts`): scoped to the active community, watermark and range passed
  through, nothing queried while the bot is not installed, offline keeps the data,
  any failure becomes a generic error state.
- `/analytics` UI (`tests/app/analytics-page.test.tsx`): redirects, range
  validation, not installed, full dashboard with UTC copy and no demo data, range
  selector, channel names with id fallback, "-" for authors on 90 days, heatmap,
  recent events without content, offline, stale and fresh, empty, error.
- Navigation: Analytics is `available` in the sidebar and the nav config.

Integration tests for the SQL itself exist in `tests/integration/` (aggregation:
per-day and per-channel counts, UTC boundary, idempotence, backfill, catch-up, late
events, retention cutoff, concurrency, a failed run; retention: cutoff, no
watermark, missing or mismatched aggregates, batches and resume, community
isolation, the failing-aggregation path; the read side: hybrid totals, 24 h and
7-day windows, daily series across W, channels, heatmap, tenant isolation). They
ran and passed on 2026-10-28 (see above).

### Verified live against Discord (CAPTURAS, `npm run bot:start` started by the developer)

Observed on 2026-10-28 (bot restarted 21:17 UTC by the developer):

- First pass right after `reconcile_done`: `analytics_run_started`,
  `channels_synced` (2 channels) and `analytics_run_finished` (1 community,
  0 failed, 0 days, 0 rows deleted, 30 ms).
- `communities.analytics_finalized_through` = 2026-10-27 (yesterday) and
  `analytics_aggregated_at` set. No aggregate rows yet, as expected: every
  recorded message is from today (2026-10-28), which is never finalized, so the
  14 messages are still read from raw events.
- `discord_channels` holds the real names ("capt", text, type 0; "General",
  voice, type 2).
- Ingestion with the new code: messages posted after the restart were stored
  (18 raw events, the last at 21:19 UTC).
- `/analytics` loads for CAPTURAS in the developer's browser. Before that, the
  same read queries were run against the dev database and returned total 18,
  last 24 h 18, last 7 days 18, 1 active author, channel "capt" at 100 %, the
  daily series and channel names in recent events. The first load failed with the
  generic error state because a `npm run dev` started before the migration kept
  the old Prisma client; restarting it fixed the error (see README, Troubleshooting).

Still **PENDING** (agents never start the bot or post in Discord):

- Aggregate rows for a finished UTC day (first possible after 00:00 UTC on
  2026-10-29) and a channel rename/delete reflected in `discord_channels`.
- A detailed visual pass of `/analytics` on 7, 30 and 90 days (charts, heatmap,
  coverage panel) and the Overview numbers side by side.
- All-time total unchanged across a watermark move.
- Stale note and offline banner behaviour on a stopped bot.
- Retention against real data: cannot happen before the 30-day window passes.

### Not verified

- Retention deleting real data in the live database (the window needs 30 days of
  data; only the integration tests exercise it).
- Aggregation and the queries on a large `message_events` table: no volume or
  performance measurement was made; the 120 s transaction timeout and the batch
  caps are untested at scale.
- Several bot processes running at once (the advisory lock is tested with
  concurrent runs on one database, not with two real processes).
- The `/analytics` page at mobile width and with a screen reader; no axe or
  Lighthouse audit.
- A database session time zone other than UTC: the web's raw timestamp parameters
  assume UTC (the Docker default).

### Known gaps and follow-ups

- Known edge: an event for a day that crosses the retention cutoff, accepted before
  midnight UTC and flushed after, makes that day un-recomputable; retention logs
  `retention_skipped` for the community until it is fixed manually. Data is kept,
  never lost.
- Per-channel distinct authors and the heatmap are not available beyond 30 days
  (raw events are only guaranteed for the retention minimum); the 90-day range
  shows "-" for authors and a 30-day heatmap.
- Analytics are recorded activity only: no history from before the bot was
  installed, and a zero day may mean the bot was offline.
- Not built, on purpose: member growth, churn, joins and leaves, retention
  cohorts (they need the `GuildMembers` privileged intent), message content.
- Discord tokens are still stored in plain text in `accounts`; encrypting them at
  rest is still deferred.
- Periodic permission re-verification of memberships is still not done.
- Channel names exist only for channels the bot has seen in the Gateway cache;
  others show their id.

## Phase 5

Automation engine MVP: rules (recorded-message threshold per UTC day -> fixed
message in a channel), the bot evaluator, `/automations` and the Send Messages
permission. Entries marked **PENDING** have not been run or recorded yet; they are
filled in from real output, never assumed.

### Verified (a real command or run observed it)

| Item                                                                                                                 | How                                                                                                                                                                                                                                  |
| -------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Migration `20261031000000_automations` applies (additive); schema valid; client generates; no drift                  | 2026-10-31: applied with `npm run db:deploy` to the dev DB and to `nexus_test`; `prisma migrate diff` shows no drift; `prisma validate` OK                                                                                           |
| Lint, typecheck, format, `npm test` (integration suites skipped) and production build pass                           | 2026-10-31: lint, typecheck, `npm test` (647 passed, 78 skipped, 2 runs) and `npm run build` pass; Prettier passes on the changed files (repo-wide `format:check` still fails on this Windows checkout because of CRLF, see Phase 4) |
| Integration tests pass against a real PostgreSQL (`automation-evaluator.int.test.ts`, `automations-web.int.test.ts`) | 2026-10-31: `npm run test:db`, 6 files, 78 passed on `nexus_test` (all integration suites, Phases 4 and 5)                                                                                                                           |

`nexus_test` is set up as in Phase 4; apply the new migration to it before
`npm run test:db`.

### Mocked (automated tests with fakes)

- Pure rule definitions (`src/lib/automations.ts`): the Zod schemas (threshold
  bounds, channel ids as snowflakes, text 1-2000 characters trimmed, name length),
  `executionKey` as `<ruleId>:<YYYY-MM-DD>` in UTC, the error codes.
- Invite URL: `permissions=3072` (View Channels + Send Messages), no secret. (Phase 5 value; Phase 7 changed it to `1099511630848`, see below.)
- Evaluator (`tests/bot/automation-evaluator.test.ts`, fake repository, fake
  sender, fake clock): the threshold and the optional channel filter, one claim per
  rule and day (a lost claim sends nothing), `decideExecution` for every status
  (stale `PENDING` resumed, stale `RUNNING` to `UNCERTAIN` / `INTERRUPTED`, a
  fresh one left alone, `UNCERTAIN` never retried, retryable `FAILED` below 3
  attempts), the Gateway check result used as is, a rule paused after the claim
  (`RULE_DISABLED`), `UNCERTAIN` also when the sender throws, one failing rule not
  stopping the others, a failing rule listing recovering on the next pass, only
  cached communities, single-flight, catch-up at start then every interval,
  `stop` awaiting the pass in flight and giving up after its timeout, logs
  without message text.
- Discord adapters (`tests/bot/automation-discord.test.ts`): `classifySendError`
  for a 429 and `RateLimitError`, permission, not-found, other 4xx, 5xx and
  network errors; the send suppresses every mention and returns the message id;
  the cache-only checks (guild unavailable, channel missing, other guild or DM,
  non-sendable type, missing View Channel / Send Messages); `botCanSend`
  (true/false/null); `botCanSend` carried by the channel directory; resync on role
  updates and on the bot's own member.
- Bot client: `rest.retries: 0` and intents still exactly `Guilds` +
  `GuildMessages`. `rejectOnRateLimit` is set in `createBotClient` but no test
  asserts it.
- Web: `saveRule` / `setRuleEnabled` / `deleteRule` / `resolveExecution` (OWNER
  and ADMIN only, scoped by `{ id, communityId }`, channel ids validated against
  the active community's `discord_channels`, unique name, 25-rule cap, resolve
  rules by UTC day and attempts), queries, the form, the history (status badges,
  text from the error code, no stored `errorMessage`), the page states (not
  allowed, bot not installed, no channels, empty, error), the permissions panel,
  the sidebar and nav config (`/automations` is `available`), the header title for
  nested pages.

Integration tests for the SQL itself (`tests/integration/`): the message count
window at the UTC boundary and the channel filter, one send per rule per day and
two evaluators in parallel sending once, the retry bound, failures before sending
using up tries, `UNCERTAIN` never resent, stale `RUNNING` / `PENDING` handling,
a rule disabled before or between claim and send, an invalid saved config skipped,
tenant isolation (other communities' messages, channels and rules), deleted and
unsynced channels, a database error not crashing the evaluator, `bot_can_send`
stored on sync; in the web mutations the validated JSON, channel rejection, the
unique name (also two simultaneous submits), the 25-rule limit, updates and
deletes scoped to the community, and two simultaneous decisions on an `UNCERTAIN`
execution with exactly one winner. They ran and
passed on 2026-10-31 (see above).

### Verified live against Discord (CAPTURAS, `npm run bot:start` started by the developer)

All **PENDING**: agents never start the bot or post in Discord. The procedure is
the manual test plan in [src/bot/README.md](../src/bot/README.md#automations-phase-5).

- PENDING: migration applied to the dev database; `npm run dev` and the bot
  restarted afterwards.
- PENDING: the bot re-authorized with Send Messages (invite link, or the role
  permission) and the permissions Discord lists are only View Channels and Send
  Messages. (Phase 5 plan; since Phase 7 the link also lists Moderate Members, so
  the list to expect now is View Channels, Send Messages and Moderate Members.)
- PENDING: a rule with threshold 1-3 and a target channel created in `/automations`.
- PENDING: after that many messages, within 60 s a message appears in the target
  channel, `automation_executed` logs `SUCCEEDED` and the history shows `SUCCEEDED`
  with the Discord message id.
- PENDING: the message appears only in the selected channel and pings nobody
  (also with `@everyone` / a role mention in the text).
- PENDING: a paused rule posts nothing.
- PENDING: more messages the same UTC day do not produce a second post.
- PENDING: Send Messages denied by a channel override gives `FAILED`
  `MISSING_PERMISSIONS` in the history and nothing is posted.
- PENDING: the bot logs of the whole run contain no message text, author ids or
  tokens.
- PENDING: `guild.members.me` is in the cache with the `Guilds` intent, and
  `bot_can_send` is filled in `discord_channels`.

### Not verified

- Everything under "Verified live" above.
- `UNCERTAIN` paths with real Discord (timeouts, 5xx, a crash mid-send): they
  cannot be provoked on demand and are covered by mocked tests only.
- A real 429 on a channel route: `rejectOnRateLimit` is not asserted by any test,
  and the classification is tested only with fake errors.
- Two bot processes evaluating at once (the unique key is tested with concurrent
  claims on one database, not with two real processes).
- `/automations` at mobile width and with a screen reader; no axe or Lighthouse
  audit.
- Behaviour with a very large number of rules or communities: no volume or
  performance measurement.

### Known gaps and follow-ups

- Only recorded messages count towards a threshold: a bot that was offline or not
  installed counts nothing, and there is no history from before installation.
- Rules fire only while the bot is running; no catch-up for a day when it was off
  (the count restarts at 00:00 UTC).
- One trigger (message threshold, UTC day) and one action (a fixed text, no
  templates, no mentions). No dry-run, no other triggers (joins, keywords,
  inactivity) or actions (roles); those need further intents or permissions.
- Editing a rule does not reset today's execution.
- Servers that installed the bot before Phase 5 must re-authorize it, or grant the
  NEXUS role Send Messages, before automations can post; a channel override can
  still deny it.
- If recording the result fails after a successful send, the execution turns
  `UNCERTAIN` after 5 minutes and the Discord message id is lost.
- Role-update bursts trigger one channel resync each (no debounce).
- The 25-rule cap is count-then-create and may be overshot by one or two under a
  race.
- `guild.members.me` must be cached (Guilds intent); untested live.
- Discord tokens are still stored in plain text in `accounts`; encrypting them at
  rest is still deferred.
- Periodic permission re-verification of memberships is still not done.

## Phase 6

Engagement: XP awarded by the bot inside the message-insert transaction, levels,
and `/leaderboard` (all time, 7 and 30 days) with an admin settings form. Entries
marked **PENDING** have not been run or recorded yet; they are filled in from real
output, never assumed. **Nothing in this phase has been observed against live
Discord**: agents never start the bot.

### Verified (a real command or run observed it)

| Item                                                                                                       | How                                                                                                                                                                                                            |
| ---------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Migration `20261204000000_engagement` applies (additive); schema valid; client generates                   | 2026-12-04: applied to the dev DB and to the test databases (`nexus_test`, `nexus_test_web`); includes the three tables, their indexes and foreign keys and the hand-written `CHECK` constraints on the ranges |
| Lint and typecheck pass                                                                                    | 2026-12-04: `npm run lint` and `npm run typecheck` clean                                                                                                                                                       |
| `npm test` (unit and component tests; integration suites skipped)                                          | 2026-12-04: 730 passed, 117 skipped (the moderation placeholder test now expects Phase 7)                                                                                                                      |
| Integration tests pass against a real PostgreSQL (`xp.int.test.ts`, `leaderboard-web.int.test.ts`, others) | 2026-12-04: `npm run test:db`, 8 files, 117 passed on `nexus_test` (all integration suites, Phases 4 to 6)                                                                                                     |
| Production build passes                                                                                    | 2026-12-04: `npm run build` passes (`/leaderboard` is a dynamic route)                                                                                                                                         |

### Mocked (automated tests with fakes)

- Pure XP rules (`tests/bot/xp.test.ts`, `computeXpAwards`): XP per message and
  totals per member; the cooldown, with the exact boundary awarding; the cooldown
  carried across batches through the persisted `lastAwardedAt`; an event older than
  `lastAwardedAt` (out of order) earning nothing; out-of-order input processed by
  `occurredAt` then message id; the daily cap clamping the award and never being
  exceeded, including XP already earned that day; the cap resetting at the UTC
  midnight boundary; events before `enabledAt` ignored (inclusive at the
  boundary); authors independent with their usernames refreshed; no events.
- The settings gate in `insertMessageEvents` (fake database): awards with valid
  enabled settings, nothing without an enabled row, an invalid row or an enabled
  row without `enabledAt` giving no XP and the `xp_settings_invalid` warning.
- Privacy tests updated honestly: the message source may expose only `id`, `bot`
  and `username` on the author (a guarded proxy throws on `globalName`, avatar or
  anything else), the DTO carries `authorUsername`, and the username is not part
  of what is written to `message_events`.
- `src/lib/engagement.ts` (`tests/lib/engagement.test.ts`): settings bounds and
  coercion, defaults, `xpForLevel`, `levelForXp` at and around every threshold, the
  progress fields, invalid input counting as 0 XP, very large totals.
  `parseLeaderboardParams`: invalid or repeated `period` and `page` fall back to
  defaults, page cap.
- Web (`tests/server/engagement`, `tests/features/leaderboard`,
  `tests/app/leaderboard-page.test.tsx`): `saveEngagementSettings` (OWNER and ADMIN
  only, validation, `enabledAt` rules), the server action (only the four fields,
  error messages), the settings form, the page states (XP off for members and for
  admins, bot not installed or offline, empty, past the last page, error), the
  table with level and progress bar, the sidebar and nav config (`/leaderboard` is
  `available`, `/moderation` is Phase 7).

Integration tests for the SQL itself (`tests/integration/`, PostgreSQL): XP, daily
totals and the username snapshot; the daily cap across batches and its reset at UTC
midnight; a duplicate batch awarding once; the same batch ingested concurrently
and overlapping or distinct concurrent batches staying consistent (advisory lock);
a failure rolling back the events and the XP together and the retry awarding once;
XP surviving the raw-event retention deletion; the username refreshed on a later
award; communities isolated and the username never written to `message_events`; a
disabled community earning nothing; events before `enabledAt` earning nothing even
when delivered late. For the leaderboard: empty with default settings; lifetime
order and tie-break by `authorDiscordId`; the 7-day window including today and the
6 days before and excluding day 7; the 30-day window; the window moving with the
clock at UTC midnight; period ties; pagination without gaps or overlaps; exactly
one full page having no next page; communities never mixed; each community's own
settings; saving settings (first enable sets `enabledAt`, a re-save keeps it, off
then on resets it, an ADMIN can save and only into the session's community,
rejections, the exact bounds). They ran and passed on 2026-12-04 (see above).

### Verified live against Discord (CAPTURAS, `npm run bot:start` started by the developer)

All **PENDING**: agents never start the bot. The procedure is the manual test plan
in [src/bot/README.md](../src/bot/README.md#xp-and-leaderboards-phase-6), CAPTURAS
only.

- PENDING: after the migration (`npm run db:deploy`, first on any other machine),
  `npm run dev` and the bot restarted so they load the new Prisma client.
- PENDING: with XP off (no settings), messages are stored and nobody earns XP;
  `/leaderboard` says XP is off.
- PENDING: as owner or administrator, XP enabled in the settings form; the page
  shows the time it counts from.
- PENDING: a message earns XP; the member appears with their username, level 1 and
  the XP per message.
- PENDING: a second message less than the cooldown (60 s) later earns nothing; one
  after the cooldown earns.
- PENDING: `/leaderboard` all time, last 7 days and last 30 days show the member;
  the period figures include today.
- PENDING (optional): with the daily cap lowered to 100, nothing is added once the
  cap is reached that UTC day.
- PENDING: a plain member (not owner or admin) sees the leaderboard without the
  settings form.
- PENDING (optional): `psql` on `community_engagement_settings` (`enabled`,
  `enabled_at`), `community_member_experience` and
  `community_member_daily_experience` shows the expected rows; `message_events` has
  no username.
- PENDING: the bot logs of the run contain no message text and no usernames.

### Not verified

- Everything under "Verified live" above.
- XP with two bot processes at once (the advisory lock is tested with concurrent
  transactions on one database, not with two real processes).
- The first change of UTC day with real data: the 7- and 30-day windows moving and
  the daily cap resetting are tested with an injected clock and with message times
  on both sides of midnight, not by waiting for midnight.
- `/leaderboard` at mobile width and with a screen reader (the progress bar has an
  accessible name and value text, untested with assistive technology); no axe or
  Lighthouse audit.
- Behaviour and cost with a very large community (thousands of members with XP): no
  volume or performance measurement.

### Known gaps and follow-ups

- Only messages the bot records count: no backfill, and nothing is earned while the
  bot is offline or not installed.
- Deleted Discord messages keep their XP (deletions are not collected).
- The username snapshot refreshes only the next time the member earns XP, so a
  renamed member keeps the old name until then.
- Cooldown anchors on message time (`occurredAt`). Concurrent batches that commit in
  the reverse order of their messages can award slightly less, never more.
- An enabled community whose settings have no `enabledAt` (only possible by editing
  the table by hand) earns nothing and logs `xp_settings_invalid` until an admin
  saves the settings again.
- `saveEngagementSettings` reads the previous row, then writes. Two simultaneous
  saves can at worst move `enabledAt` later, which only means less XP.
- Daily XP rows (one per active member per UTC day) are kept indefinitely: the
  lifetime total survives raw-event retention, but the daily table has no pruning.
- Deferred on purpose: role rewards for levels and public (signed-out)
  leaderboards. Moderation moved to Phase 7.
- Discord tokens are still stored in plain text in `accounts`; encrypting them at
  rest is still deferred.
- Periodic permission re-verification of memberships is still not done.

## Phase 7

Moderation (warnings, timeouts and timeout removals, case history,
`UNCERTAIN` reconciliation), the NEXUS audit trail (`/moderation/audit`), the
Moderate Members bot permission and, before it, a Next.js security upgrade.
Entries marked **PENDING** have not been run or recorded yet; they are filled in
from real output, never assumed. **Nothing in this phase has been observed against
live Discord**: agents never start the bot. NEXUS is not production-ready.

### Next.js security preflight (2026-12-04)

Before starting Phase 7 the dependencies were checked against published advisories
(decision: [ADR-052](DECISIONS.md#adr-052)).

| Change                                                                                                                                       | Result                                                                                                                                                                                |
| -------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `next` and `eslint-config-next` 16.4.3 -> **16.5.0** (latest stable 16.x)                                                                    | Fixes GHSA-pc58-hwjq-p385, GHSA-mfr8-8qww-v76h, GHSA-vc7v-qv4w-wrv8, GHSA-7qx7-33qx-rqx2, GHSA-f3mh-rxg3-f5g2, GHSA-rhh4-g77r-r9qj and GHSA-vvgp-ww4w-46vf (all fixed in 16.4.5)      |
| GHSA-pc58-hwjq-p385 (cross-client response injection when a fetched response is forwarded to several clients)                                | Not applicable to NEXUS: no route handler or middleware returns a fetched `Response`. Upgraded anyway                                                                                 |
| Transitive: `ws` -> 8.23.1 (GHSA-37g9-w4hg-h9qr), `cross-spawn` -> 7.1.2 (GHSA-ghv9-86vm-4v8m), `minimatch` and `typescript-eslint` packages | Fixed by `npm audit fix`                                                                                                                                                              |
| `effect` 3.20.0, pinned by `@prisma/config` 7.10.1 (GHSA-7589-6fvf-x4pw, ReDoS in `Schema.TemplateLiteral`)                                  | **Left, documented.** Prisma CLI at development time only; the only fix offered is downgrading to Prisma 6 (breaking). The only newer Prisma, 8.0.0, is a release candidate (ADR-005) |
| Typecheck, lint, tests (730 passed) and `npm run build` before and after the upgrade                                                         | Passed both times                                                                                                                                                                     |

### Verified (a real command or run observed it)

| Item                                                                                                                                                                   | How                                                                                                                                                                                         |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Migration `20261204120000_moderation` applies (additive): two tables, three enums, indexes, foreign keys and the hand-written CHECK, partial unique index and triggers | 2026-12-04: applied to the dev database and `nexus_test` (plus temporary per-agent test databases, since dropped); `prisma validate` passes and `migrate diff --exit-code` reports no drift |
| Lint and typecheck pass                                                                                                                                                | 2026-12-04: `npm run lint` and `npx tsc --noEmit` clean                                                                                                                                     |
| `npm test` (unit and component tests; integration suites skipped)                                                                                                      | 2026-12-04: 945 passed, 184 skipped (85 files)                                                                                                                                              |
| Integration tests pass against a real PostgreSQL (`moderation-executor.int.test.ts`, `moderation-web.int.test.ts`, `audit-web.int.test.ts`, others)                    | 2026-12-04: `npm run test:db`, 11 files, 184 passed                                                                                                                                         |
| Production build passes                                                                                                                                                | 2026-12-04: `npm run build` passes on Next.js 16.5.0 (routes `/moderation`, `/moderation/cases/[id]`, `/moderation/audit`)                                                                  |

The integration suites run against `nexus_test` as in Phase 4; apply the new
migration to it before `npm run test:db`. They exercise the real database
guarantees (unique request id, one active request per member, immutable request
fields, append-only audit rows, completion and audit event in one transaction,
concurrent claims and resolutions) with a **fake Discord**.

### Mocked (automated tests with fakes)

- Shared rules (`tests/lib/moderation.test.ts`, `moderation-params.test.ts`,
  `audit-params.test.ts`): the request schema (user id, reason sanitizing and 3 to
  512 characters, duration 60 to 2,419,200 seconds only for timeouts), the error
  code texts, list filters and pages falling back to the default on anything
  invalid.
- Invite URL (`tests/lib/discord-invite.test.ts`): `permissions=1099511630848`
  built as a bigint from `PermissionFlagsBits`, `scope=bot`, no secret, invalid ids
  give null.
- Executor (`tests/bot/moderation-executor.test.ts`, fake repository and fake
  Discord): WARN with no Discord write; TIMEOUT storing `timeoutUntil` before the
  write; TIMEOUT_REMOVE on a live timeout and on a member who is not timed out; the
  checks before any write (member missing, network error on the read, Moderate
  Members missing, guild unavailable, the bot as target, guild outside the
  allowlist, expired request, lost claim); write outcomes (429, 5xx and network
  errors as `UNCERTAIN`, an adapter that throws, an `UNCERTAIN` case never picked
  up again); retries bounded in attempts and delay; stale `RUNNING` to `UNCERTAIN
INTERRUPTED`; read-only verification (applied, not applied, no stored end,
  member gone, transient error, only allowlisted guilds); logs without the reason
  or the username.
- discord.js adapter (`tests/bot/moderation-discord.test.ts`): permission bit read
  from the cache, the forced REST fetch, owner, Administrator and role-position
  facts, the write calls (`disableCommunicationUntil`, `timeout(null)`), and the
  error classification tables for reads and writes.
- Web server (`tests/server/moderation`, `tests/server/audit`,
  `tests/server/communities/select.test.ts`, the automations and engagement
  mutation tests): the case and its audit event in one transaction from the session
  community, the same request id returning the same case, "in progress", resolve
  and correction rules, roles (a moderator cannot act), scoped queries and filters,
  audit hooks for XP settings, automation rules (without message text) and
  `community.connected`.
- UI (`tests/app/moderation-page.test.tsx`, `audit-page.test.tsx`,
  `tests/features/moderation/create-case-form.test.tsx`, navigation, empty-state
  and install-panel tests): the page gate (members denied, moderators read-only),
  the form (how to copy a user id, validation, confirmation step for timeouts and
  removals, custom duration limits, a fresh request id after success), the offline
  notice, the audit filters, and Moderation shown as available in the navigation.
- Integration tests (above): real PostgreSQL with a fake Discord; see the counts
  row.

### Verified live against Discord (CAPTURAS, `npm run bot:start` started by the developer)

All **PENDING**: agents never start the bot. The procedure is the manual test plan
in [src/bot/README.md](../src/bot/README.md#moderation-phase-7), **CAPTURAS only**.
Never use the friends' server ("Gestión de Protocolos Nacionales"), which already
has its own moderation bot (dfti.security).

1. PENDING: update the bot's permissions. Either re-invite with the new link from
   the dashboard (Discord lists View Channels, Send Messages and Moderate Members),
   or in Server Settings -> Roles -> the NEXUS role, turn on Moderate Members. Then
   drag the NEXUS bot role **above** the role of the test member.
2. PENDING: `npm run db:deploy` if the migration is not applied on this machine;
   restart `npm run dev` and, in another terminal, `npm run bot:start` (a stale
   Prisma client does not know the new tables).
3. PENDING: as owner or administrator, issue a **warning** to a test account by its
   user id (Developer Mode -> Copy User ID); the case goes `PENDING` to
   `SUCCEEDED` within about 5 seconds and shows the member's username.
4. PENDING: the warning appears in the case list, in its case detail and in
   `/moderation/audit` (`moderation.warn.requested`, then
   `moderation.case.succeeded` by the bot).
5. PENDING: a **60 second timeout** on a test user; the form asks for a second
   confirmation that repeats target, duration and reason.
6. PENDING: in Discord the member shows the timeout and cannot send messages; the
   server's own Audit Log shows `NEXUS case <id>: <reason>`.
7. PENDING: **remove the timeout** from NEXUS (a new request on the same member).
8. PENDING: in Discord the timeout is gone and the member can write again.
9. PENDING: target a member whose highest role is **above** the bot's: the case
   fails with `ROLE_HIERARCHY` and a readable message.
10. PENDING: turn Moderate Members **off** on the bot role and retry a timeout: the
    case fails with `MISSING_PERMISSIONS`. Turn it **back on** afterwards.
11. PENDING: the failed cases show their error in the list and in the detail, and
    the audit trail has `moderation.case.failed` for each.
12. PENDING: **double click** the submit button, or submit twice, and send a second
    timeout request for a member whose first one is still pending: only one case and
    one Discord action exist.
13. PENDING: the bot's terminal logs contain no reason text, no usernames, no
    message content and no tokens (only case id, community id, action, status and
    error code).

Optional, if it can be provoked safely: an `UNCERTAIN` case (stop the bot while a
case is `RUNNING`), its read-only verification, and the **Applied** / **Not
applied** buttons.

### Not verified

- Everything under "Verified live" above: not one timeout, warning or audit event
  has been produced against a real Discord server.
- The exact permission list on Discord's authorize page and what a
  re-authorization shows for an existing install.
- Real Discord behaviour for the error classification: the HTTP status and code
  paths are tested with constructed `DiscordAPIError` objects, not with real
  responses (including the 403 / 50013 case for hierarchy and the rate-limit path).
- The 1 second tolerance when verifying an `UNCERTAIN` timeout against Discord's
  rounded `communication_disabled_until`.
- Two bot processes at once: the conditional claims are tested with concurrent
  calls on one database, not with two real processes.
- A timeout of a real member whose roles change between the check and the write.
- Moderation and audit pages at mobile width and with a screen reader; no axe or
  Lighthouse audit.
- Behaviour and cost with a large number of cases or audit events: no volume or
  performance measurement.
- The Next.js 16.5.0 upgrade beyond typecheck, lint, tests and the production
  build: no manual pass through the running app was recorded.

### Known gaps and follow-ups

- Supported actions are warning, timeout and timeout removal only. No ban, kick,
  role change or message deletion, no content moderation or auto-moderation, no
  direct message to the target (a warning is a record only), no member search (the
  target is a user id; a search needs the members intent).
- A warning needs the bot online, because the bot verifies the user is a member.
- Timeouts need the bot role above the target and Moderate Members; the owner and
  members with Administrator cannot be timed out. Servers that installed the bot
  before Phase 7 must re-authorize it or grant the role Moderate Members.
- A request the bot has not started within 10 minutes is `FAILED`
  `REQUEST_EXPIRED` and never executed.
- An `UNCERTAIN` case is never re-executed by the bot; a person decides (or the
  read-only verification settles it). A verified "not applied" still waits for a
  person.
- The audit trail contains only what NEXUS did. Anything done directly in Discord
  or by another bot (for example dfti.security) is not in it, and there is no View
  Audit Log permission or `GuildModeration` intent.
- The audit trail is append-only through database triggers: `TRUNCATE` is not
  blocked and a database superuser can bypass the triggers. A community with audit
  events cannot be deleted by cascade (NEXUS never deletes communities). No
  retention, hash chain or export. Reasons and correction notes are visible to all
  who may view the trail.
- Case list capped at 100 pages of 25; audit trail at 200 pages of 25 (filter by
  date to go further).
- Gateway intents are unchanged (`Guilds`, `GuildMessages`).
- **Deferred:** encrypting the stored Discord OAuth tokens in `accounts` (still
  plain text, Auth.js adapter default), periodic permission re-verification of
  memberships, and Prisma 8 (still a release candidate, so the `effect` advisory
  above stays).
- **NEXUS is not production-ready.**

## Not implemented yet (by design)

Joins / leaves / voice / reactions (and the member growth, churn and cohort analytics that need them), further automation triggers and actions beyond the Phase 5 MVP (member joined, keywords, inactivity, role assignment, templates, dry-run), moderation beyond warnings and timeouts (ban, kick, role and message actions, content moderation, direct messages, member search), role rewards and public leaderboards for XP, reading Discord's own Audit Log. See [PROJECT_PLAN.md](PROJECT_PLAN.md).
