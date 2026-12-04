# Decisions

Short ADR-style records. Status is "Accepted" unless noted.

<a id="adr-001"></a>

## ADR-001: npm as package manager

- **Context:** pnpm is not installed on the development machine; npm ships with
  Node.
- **Decision:** use npm; commit `package-lock.json`; `.npmrc` sets
  `save-exact=true`; dependency versions are pinned exactly.
- **Consequence:** zero extra tooling for contributors. Can migrate later.

<a id="adr-002"></a>

## ADR-002: Single package at the repo root, no workspaces

- **Context:** one product with a web app and (later) a bot sharing the DB layer.
- **Decision:** one `package.json`; the bot will live in `src/bot/` as a separate
  process. No Turborepo/pnpm workspaces.
- **Consequence:** simpler imports and tooling. If independent releases become
  necessary, extract `src/lib` / `src/server` into packages then.

<a id="adr-003"></a>

## ADR-003: Next.js App Router, TypeScript strict, Tailwind v4, shadcn/ui

- **Decision:** Next.js 16 App Router, `src/` dir, alias `@/*`. TypeScript
  `strict` plus `noUncheckedIndexedAccess`. Tailwind v4 configured in CSS
  (`globals.css`). shadcn/ui prepared (`components.json`, `cn()`), components
  added on demand.
- **Deviation from scaffold:** `create-next-app` 16.4 enables `cacheComponents`
  and `partialPrefetching`; both were removed. `cacheComponents` conflicts with
  `export const dynamic = "force-dynamic"` used by the probes and changes
  caching semantics the project has not opted into. Revisit deliberately.
- **Deviation:** no remote Google Fonts at build time; a system font stack is
  used until the design system chooses fonts (builds stay offline-safe).

<a id="adr-004"></a>

## ADR-004: Pin TypeScript 6 and ESLint 9

- **Context:** the latest releases are TypeScript 7.0.2 and ESLint 10.x, but `typescript-eslint@8.72.1` (used by `eslint-config-next@16.4.3`) peers on `typescript <6.1.0`, and `eslint-plugin-react` / `eslint-plugin-jsx-a11y` only support ESLint up to 9.
- **Decision:** stay on `typescript@6.0.3` and `eslint@9.39.5` (what npm
  resolves compatibly). Re-evaluate when `eslint-config-next` supports them.

<a id="adr-005"></a>

## ADR-005: Prisma 7.10.1 (stable), not the 8.0 release candidate

- **Context:** the `prisma` npm `latest` dist-tag currently points to
  `8.0.0-rc.28`, while `@prisma/client` `latest` is `7.10.1`.
- **Decision:** pin both `prisma` and `@prisma/client` to `7.10.1`, plus
  `@prisma/adapter-pg` and `pg` (Prisma 7 requires a driver adapter). Use the
  `prisma-client` generator with output `src/generated/prisma` (gitignored,
  generated on `postinstall`) and `prisma.config.ts` for CLI config.

<a id="adr-006"></a>

## ADR-006: Initial schema is only User, Community, CommunityMembership

- **Decision:** model identity (`User`), the managed Discord server
  (`Community`) and the role link (`CommunityMembership`, enum `CommunityRole`)
  only. snake_case table/column names via `@@map`/`@map`.
- **Why only these:** every later feature (events, analytics, automations,
  moderation, XP) hangs off "who is the user" and "which community, with what
  role". Event/analytics tables depend on decisions made in Phases 2-3 (what the
  bot can ingest, retention), so modelling them now would be guesswork.
  `Community.ownerId` uses `onDelete: Restrict`; memberships cascade.

<a id="adr-007"></a>

## ADR-007: Lazy environment validation

- **Decision:** `getEnv()` validates with Zod on first use and memoises; no
  import-time validation. `next build`, static pages and tests do not require
  `DATABASE_URL`. Errors name variables, never values.

<a id="adr-008"></a>

## ADR-008: Health (liveness) and ready (readiness) split

- **Decision:** `/api/health` never touches the DB; `/api/ready` runs `SELECT 1`
  with a 2 s timeout and returns a generic 503 on any failure, so orchestrators
  do not restart a healthy process just because the DB is down, and no
  connection details leak.

<a id="adr-009"></a>

## ADR-009: Initial migration generated without a database

- **Context:** Docker Desktop was not running when the foundation was built.
- **Decision:** generate `prisma/migrations/20261028000000_init/migration.sql`
  with `prisma migrate diff --from-empty --to-schema prisma/schema.prisma
--script`, and add `migration_lock.toml` (`postgresql`). The output was
  reproduced and compared byte for byte.
- **Consequence:** the SQL is derived from the schema, but **has not been applied
  to a real PostgreSQL**. Verify with `npm run db:up && npm run db:deploy`
  before building on it. If it needs changes, regenerate it (no data exists yet).

<a id="adr-010"></a>

## ADR-010: Vitest with the DB module mocked

- **Decision:** tests live in `tests/` (mirroring `src/`), run in Node. `server-only`
  is aliased to an empty stub in `vitest.config.mts`. DB-dependent code is tested
  with mocks; integration tests against Compose PostgreSQL can be added later.
  Component tests (added with the UI work) use jsdom and Testing Library; a
  file opts in with `// @vitest-environment jsdom`, so everything else stays on
  the faster Node environment.

<a id="adr-011"></a>

## ADR-011: Self-hosted Geist fonts via the `geist` package

- **Decision:** Geist Sans and Geist Mono from the `geist` npm package, loaded
  through `next/font/local`, exposed as `--font-geist-sans` / `--font-geist-mono`
  and mapped to `--font-sans` / `--font-mono` in `globals.css`.
- **Why:** `next/font/google` downloads fonts at build time and fails offline;
  the package ships the variable woff2 files, so builds are reproducible with no
  network and no third-party requests at runtime. Geist has good tabular
  numerals (used for every metric) and a matching mono for usernames.
- **Trade-off:** two families, no distinct display face; hierarchy comes from
  size, weight and spacing instead.

<a id="adr-012"></a>

## ADR-012: Recharts through the shadcn `chart` primitive

- **Decision:** charts use Recharts 3 wrapped by shadcn's `ChartContainer`,
  `ChartTooltip`. Colors come from `--chart-*` tokens.
- **Why:** it is the shadcn-supported route (tokens, tooltip styling, config
  typing), supports keyboard navigation through `accessibilityLayer`, and avoids
  hand-rolled SVG for time axes and tooltips. Hand-written SVG was considered
  and rejected for the tooltip and axis work it would re-implement.
- **Consequences:** chart components are client components (they receive
  serialisable data from server components). Animation is disabled on marks.
  Each chart needs its own text summary and hidden data table because Recharts
  output alone is not useful to screen readers (see `ChartCard`, `SrDataTable`).

<a id="adr-013"></a>

## ADR-013: Deterministic demo data behind `getDashboardData()`

- **Decision:** the dashboard reads a typed `DashboardData` produced by a pure
  generator (seeded mulberry32 PRNG, fixed reference end date constant). The
  data carries `source: "demo" | "live"`; the UI shows the demo banner and
  "(demo)" labels only when the source is `"demo"`.
- **Why:** SSR and hydration must agree, tests must be reproducible, and the
  app must never imply a real server is connected. Using `Date.now` or
  `Math.random` would break all three.
- **Consequences:** the "current date" of the demo is fixed (2026-10-26) and will
  look stale over time; that is intended. Phase 4 replaces the body of
  `getDashboardData()` and nothing in the UI changes.

<a id="adr-014"></a>

## ADR-014: Navigation config with a `"soon"` status

- **Decision:** `src/config/navigation.ts` lists every planned section with
  `status: "available" | "soon"`, its roadmap phase and planned scope. The
  sidebar shows a "Soon" badge on unavailable items; their routes exist and
  render the shared `ComingSoon` page, which reads the same config.
- **Why:** users see where the product is going without fake UI, links never
  404, and the sidebar, header title, page metadata and placeholder text cannot
  drift apart. Making a section real is one change: set `status: "available"`
  and replace the page body.
- **Consequences:** the nav list is static and a client component imports it
  directly (icon components cannot cross the server/client boundary as props).
  A test asserts exactly one available item and unique hrefs.

<a id="adr-015"></a>

## ADR-015: Auth.js v5 with the Prisma adapter

- **Decision:** `next-auth@5.0.0-beta.32` (pulls `@auth/core` 0.41.3) and
  `@auth/prisma-adapter@2.11.3`, both pinned exactly. The configuration is a
  function (`NextAuth(() => buildAuthConfig())`), evaluated per request, so
  importing it needs neither the database nor any auth variable. Env names are
  the v5 ones: `AUTH_SECRET`, `AUTH_DISCORD_ID`, `AUTH_DISCORD_SECRET`. They are
  optional for `next build` and the tests; `isAuthConfigured()`
  (`src/lib/env.ts`) says whether sign-in can work, and every protected page fails
  closed (redirect to `/login?error=Configuration`) when it cannot.
  `AUTH_URL` / `AUTH_TRUST_HOST` are read by Auth.js itself: in production
  (`next start` on any host, including localhost) one of them must be set or
  Auth.js answers `UntrustedHost`; `trustHost: true` is deliberately not
  hard-coded.
- **Why:** it is the maintained OAuth + session layer for Next.js, handles PKCE,
  state, CSRF and cookies, and the adapter gives database sessions for free.
  Writing OAuth by hand would re-implement exactly the parts that are easy to get
  wrong. v5 is still tagged beta, but it is the line that supports Next 16 (peer
  range `^16`); v4 does not.
- **Prisma 7 compatibility:** the adapter's peer range (`@prisma/client >=2.26`)
  accepts 7.10.1, so no `overrides` are needed. Its types still import
  `PrismaClient` from `@prisma/client`, while this repo uses the `prisma-client`
  generator with a custom output, so `getDb()` is cast once (`as unknown as
Parameters<typeof PrismaAdapter>[0]`) in `src/server/auth/config.ts`. At runtime
  the adapter only calls the `user`, `account` and `session` delegates on our
  flow, and all of them exist.
- **`VerificationToken` is omitted:** only the email provider calls it, and no
  email provider is configured. Adding one later means adding the model and a
  migration.
- **Trade-offs:** a beta dependency (pinned, so upgrades are deliberate); two
  copies of the profile (`name`/`image` for Auth.js, `displayName`/`avatarUrl` for
  NEXUS) because the adapter writes the first pair verbatim; Discord tokens are
  stored in plain text in `accounts`, as the adapter does by default. Encrypting
  them at rest is a future hardening item.
- **What Auth.js does not do and we add (`src/server/auth/sync.ts`):** on later
  sign-ins Auth.js only opens a session and does not update the stored tokens or
  the profile, which would leave a stale Discord token. An `events.signIn` handler
  refreshes the account tokens and the user profile on every sign-in. A custom
  `logger` prints only the error type, because Auth.js otherwise logs whole error
  objects whose causes can contain response bodies.

<a id="adr-016"></a>

## ADR-016: Database sessions, minimal public session, server-side authorization

- **Decision:** `session: { strategy: "database", maxAge: 30 days, updateAge: 1
day }`. The `session` callback builds the session from scratch from three
  whitelisted fields, `{ user: { id, name, image }, expires }` (`toPublicSession`),
  never by spreading what the adapter hands over (that object contains the session
  token and the full user row). No tokens, no `discordId`, no email.
- **Authorization rule:** access is decided on the server, with `requireUser()` /
  `getCurrentUser()` (`src/server/auth/user.ts`), in server components, server
  actions and route handlers. Never client state. The `(app)/(protected)` layout
  is only a first gate: layouts are not re-rendered on client navigation, so every
  page or action that reads user data calls `requireUser()` itself. Both helpers
  call `connection()` first so these routes are never prerendered (a build without
  auth variables must not bake "not configured" into static HTML; this was caught
  during verification, the first build marked `/` as static).
- **No `proxy.ts`:** with database sessions a proxy cannot validate a session (it
  would need a database round trip on every request). A cookie-presence check
  would be UX only, would add a second place where the rule can drift, and is easy
  to mistake for security. Unauthenticated users are redirected by the server
  components instead.
- **Why database sessions:** a session can be revoked server-side (sign-out
  deletes the row), nothing token-shaped is in the cookie, and the cookie stays
  small. The cost is one indexed read per request, deduplicated per request with
  React `cache`.
- **Consequence:** the sliding expiry is refreshed when `auth()` runs in a route
  handler or action, not while rendering a server component (cookies cannot be set
  there), so a session may expire up to `maxAge` after the last write rather than
  after the last visit. Acceptable at 30 days.

<a id="adr-017"></a>

## ADR-017: Discord scopes `identify guilds`, email stays null

- **Decision:** the Discord provider requests exactly `identify guilds`. There is
  no `email` scope, so `users.email` is always null. A custom `profile()`
  (`mapDiscordProfile`, validated with Zod) returns the columns of the existing
  `User` model: `discordId` (profile id), `username`, `displayName`
  (`global_name ?? null`), `avatarUrl` (CDN URL; Discord's default avatar when none
  is set), `email: null`, plus `name`/`image` for the adapter.
- **Why:** NEXUS needs to know who you are and which servers you manage, nothing
  more. Less data requested means less to protect and a shorter consent screen.
  Because the email is null, Auth.js never tries to link accounts by email (its
  main account-takeover guard) and identity is the Discord id alone, which is
  stable.
- **Consequence:** NEXUS cannot email users. If that is ever needed it is a
  separate, explicit decision (new scope, new consent).

<a id="adr-018"></a>

## ADR-018: Schema changes for auth and community discovery (additive migration)

- **Decision:** migration `20261028120000_auth`, additive only; the
  `20261028000000_init` file is untouched. It adds:
  - `users.name`, `users.image`, `users.email_verified` (fields the adapter reads
    and writes; `email_verified` stays null) and the relations to the two new
    tables;
  - `accounts` (adapter model, unique `(provider, provider_account_id)`, cascade
    on user delete) and `sessions` (`session_token` unique, cascade);
  - `communities.owner_id` becomes nullable (`DROP NOT NULL`, non-destructive),
    `onDelete: Restrict` kept. Meaning: the NEXUS user who is the Discord owner of
    the guild, if known. A community can exist before its Discord owner has ever
    signed in (an administrator may register it first);
  - `communities.bot_connected_at` (null = the NEXUS bot is not installed; nothing
    sets it in Phase 2, Phase 3 will);
  - `community_memberships.last_verified_at` (last time Discord confirmed the
    permission, set on every selection).
- **Not added:** `connectedById` on `Community`. `memberships.joinedAt` already
  answers "who connected it first", and a nullable foreign key to maintain would
  carry no information the data does not have.
- **How it was produced:** `prisma migrate dev` was avoided on purpose (it can
  propose a reset on a database with data). The SQL came from `prisma migrate diff
--from-migrations ... --to-schema ... --script` using a throwaway shadow database
  (Prisma 7 takes the shadow URL from the config file, there is no CLI flag), and
  was applied with `prisma migrate deploy`.

<a id="adr-019"></a>

## ADR-019: Discord API client, token refresh and eligibility rules

- **Decision:** `src/server/discord/`.
  - `permissions.ts`: permission bitfields are parsed as `BigInt` from digit-only
    strings (anything else is `0n`, so a malformed value never grants access; bits
    above 2^53 stay exact). A guild is eligible when the user is the owner, or has
    `ADMINISTRATOR` (`1<<3`) or `MANAGE_GUILD` (`1<<5`); the strongest reason is
    returned (`owner`, `administrator`, `manage_server`).
  - `api.ts`: `fetchCurrentUserGuilds(token)` validates the response with Zod
    (extra fields tolerated) and never throws. It returns `unauthorized`
    (401/403), `rate_limited` (429; one inline retry if `retry_after` is 2 s or
    less, otherwise the value is returned), `unavailable` (5xx, network, 8 s
    timeout through `AbortSignal.timeout`) or `invalid_response`. `fetch` and
    `sleep` are injectable. Caught errors are dropped, not wrapped, so a token can
    never end up in a message.
  - `tokens.ts`: `getValidDiscordAccessToken(userId)` refreshes with a 60 s skew
    using the stored refresh token, persists the rotated pair in one `update`, and
    answers `reauth_required` (no account, no usable token, missing `guilds` scope,
    `invalid_grant`) or `unavailable` (network, 5xx, bad response). Discord rotates
    refresh tokens, so two concurrent refreshes race: on `invalid_grant` the row is
    re-read and a token stored meanwhile by the other request is used instead of
    forcing a new sign-in.
  - `guilds.ts`: `getEligibleGuilds(userId)` combines the above, filters, and
    annotates each guild (already a NEXUS community, bot connected, the user is
    already a member). Any unexpected failure, including the database, becomes
    `unavailable`.
- **Why live calls and no cache:** the guild list is the authorization source for
  community selection; a stale cache would let a demoted admin keep access. Calls
  are rare (onboarding and selection).
- **Consequence:** tokens are only handled by server code; they are never
  returned to a component, logged or put in a session.

<a id="adr-020"></a>

## ADR-020: Community selection, tenant isolation and the active-community cookie

- **Decision:** `src/server/communities/`.
  - `selectCommunity(userId, guildId)` validates the id as a snowflake, then
    re-fetches the user's guilds from Discord and requires the guild to be in that
    list with owner / Administrator / Manage Server. The submitted id is never
    trusted on its own. In one transaction it upserts the `Community` (name and
    icon refreshed; `ownerId` set only if the user is the Discord owner and none is
    recorded) and upserts the user's own membership (`OWNER` if owner, else
    `ADMIN`; a former owner is demoted to `ADMIN`; other existing roles are kept)
    with `lastVerifiedAt = now`. It is idempotent, only writes the caller's
    membership, and retries the whole transaction once on a Prisma `P2002` (two
    first-time selections of one guild racing on `discord_guild_id`; Postgres
    aborts the losing transaction, so the retry restarts it).
  - Tenant isolation: the only ways to read a community are
    `listUserCommunities(userId)` and `getUserCommunity(userId, communityId)`, both
    through a membership row. There is no unscoped "get by id".
  - The active community is a hint stored in the httpOnly, `SameSite=Lax`,
    `Secure`-in-production cookie `nexus_community`. `getActiveCommunity(userId)`
    re-validates it against the memberships on every call (a forged or stale id is
    ignored) and falls back to the most recently joined membership, then to null.
  - `selectCommunityAction(prevState, formData)`
    (`src/features/communities/actions.ts`) is the form entry point for
    `useActionState`: it takes the user from the session (never from the form),
    calls `selectCommunity`, sets the cookie and redirects to `/`, or returns a
    typed error state.
- **Layering:** `src/server/*` holds data access and Discord I/O (as `server/db`
  already did); `src/features/*` holds the actions and components routes use.
  Routes import from features; features import from `server/*`.
- **Consequence:** a user who loses Manage Server on Discord keeps their old
  membership until a later selection re-verifies it. Periodic re-verification
  (using `lastVerifiedAt`) belongs to Phase 3, when real data starts depending on
  it.

<a id="adr-021"></a>

## ADR-021: Public demo at `/demo`, authenticated app at `/`

- **Decision:** the existing demo dashboard moved from `/` to the public `/demo`
  route (same components and shell, same demo banner). `/` and every other app
  route (`/analytics`, `/automations`, `/moderation`, `/leaderboard`, `/settings`,
  `/onboarding`) live in `src/app/(app)/(protected)/` and require a session.
  `/login`, `/demo`, `/api/health`, `/api/ready` and `/api/auth/*` are public. `/`
  redirects to `/onboarding` when the user has no community, and otherwise shows a
  "not connected" state until the bot exists.
- **Why:** visitors and reviewers can still see the product without a Discord
  account or any configuration, and the demo can never be mistaken for the user's
  real data because it has its own URL.

<a id="adr-022"></a>

## ADR-022: The demo state is per route, not a global switch

- **Decision:** `siteConfig.dataMode` (a constant `"demo"`) is gone.
  `DemoIndicator` is a client component that renders only when the pathname is
  `/demo` (`isDemoPath`, `src/config/navigation.ts`). Navigation stays in one
  config: Overview has an optional `demoHref: "/demo"`, and `SidebarNav` links and
  highlights it through `resolveNavHref` / `isActivePath` while on the demo; the
  other items keep their own links and "Soon" badges. `/` keeps being the
  Overview link everywhere else (the Brand link too: `requireUser()` decides what
  a visitor sees there).
- **Why:** with real communities, a global "demo" flag would label real pages as
  demo (or the reverse). Which data is on screen is a property of the route:
  `/demo` is always synthetic, everything under `(protected)` is never synthetic.
- **Consequence:** a visitor on `/demo` who clicks a "Soon" section is sent to
  `/login` by the server guard; acceptable for now.

<a id="adr-023"></a>

## ADR-023: Account menu in the header and a membership-only community switcher

- **Decision:** the header's static "Guest" placeholder is replaced by an `account`
  slot, filled in `(app)/layout.tsx` with the server component `HeaderAccount`
  (`features/auth`). Signed in, it renders the client `UserMenu`: a Radix
  `DropdownMenu` (a hand-written shadcn-style `ui/dropdown-menu.tsx` on the
  existing `radix-ui` package, so keyboard, focus and ARIA behaviour come from
  Radix) with the avatar or initials, the name, the community switcher (only when
  the user has more than one), "Change community" (`/onboarding`) and "Sign out"
  (a form posting `signOutAction`). Signed out (the demo) it renders a "Sign in"
  link. The menu items that submit forms call `preventDefault` in `onSelect`, so
  the menu is not unmounted before the form submits. The props of `UserMenu` are
  `{ name, image }`, community `{ id, name }` pairs and the active id: no user id,
  no tokens, no Discord account data.
- **Switcher action:** `switchActiveCommunityAction` takes the user from
  `requireUser()`, looks the submitted id up with `getUserCommunity(user.id, id)`
  (a membership lookup) and sets the cookie only on a hit; any other value
  (someone else's community, unknown, empty, oversized) changes nothing. It makes
  no Discord call, unlike `selectCommunityAction`, because switching between
  communities the user already has needs no new authorization. Tests cover
  tenant isolation with the in-memory DB.
- **Why a slot and not an import in `AppHeader`:** `components/layout` must not
  import `server/*` or `features/*` (layering). The layout passes the account in.
- **Resilience:** `HeaderAccount` catches any failure while reading the session or
  memberships and renders the signed-out link, so the public demo never fails
  because the database is down. A visible side effect: the demo is now rendered
  per request (the session cookie is read), not prerendered.

<a id="adr-024"></a>

## ADR-024: Onboarding and Overview states

- **Decision:**
  - `/` for a signed-in user without a community **redirects** to `/onboarding`
    instead of rendering a call-to-action card: there is exactly one place that
    explains how to connect a server, and the redirect is testable and
    unambiguous.
  - `/` with a community whose bot is not connected shows an honest page:
    community header (icon or initials, name, role), why live analytics need the
    bot (Phase 3), what will appear, a disabled "Invite bot" button, and links to
    `/demo` ("See what it will look like") and `/onboarding`. It contains no
    numbers. A community with `botConnected = true` (impossible before Phase 3)
    gets a neutral "live analytics arrive in Phase 4" placeholder, still no data.
  - `/onboarding` renders each result of `getEligibleGuilds` as its own state:
    the list (reason badge, connection badge, "Selected" for the active
    community, Connect or Select with pending state and inline errors per error
    code, rate limits with a wait in seconds, a "Sign in again" action for
    `reauth_required`), an empty state that states the permission rule, a
    reconnect card, a rate-limit card and an unavailable card with a reload link.
    The view (`OnboardingView`) is pure presentation; the page does the session
    check and data loading.
  - The Discord sign-in buttons use `useFormStatus` (`DiscordSubmitButton`) so a
    double click cannot start two authorizations.
  - The Settings entry no longer lists "Sign in with Discord" as planned (it
    exists); it is assigned to Phase 3 (installing and disconnecting the bot is
    its first real content).
- **Accessibility detail:** a button's accessible name is set with `aria-label`
  ("Connect Pixel Guild"), not a visually hidden span, because adjacent inline
  text nodes concatenate without a space in the accessible-name computation.
- **Consequence:** `alreadySelected` from `getEligibleGuilds` means "the user has a
  membership", not "is the active community"; "Selected" is computed by comparing
  the community id with `getActiveCommunity`.

<a id="adr-025"></a>

## ADR-025: A framework-agnostic Prisma core; `server-only` stays on the web entry

- **Context:** the bot is a plain Node process (run with `tsx`). The `server-only`
  package throws when it is imported outside the React Server environment, and
  `@/server/db` (index, client, ping) imports it on purpose to keep database code
  out of client bundles.
- **Decision:**
  - The Prisma client construction (PrismaPg adapter, lazy singleton cached on
    `globalThis` outside production) moved to `src/server/db/prisma.ts`, which
    does not import `server-only` and exports `createPrismaClient()` and
    `getPrismaClient()`.
  - `src/server/db/client.ts` keeps `import "server-only"` and `getDb()` now
    delegates to `getPrismaClient()`; `src/server/db/index.ts` is unchanged. Web
    behaviour and all existing tests are unchanged.
  - The bot imports `@/server/db/prisma` directly and never `@/server/db`.
  - ESLint `no-restricted-imports` enforces the boundaries: `src/bot/**` may import
    only `@/server/db/prisma` from `@/server` and no `next/*`, Auth.js,
    `server-only` or web UI code; `src/components/**` and
    `src/features/**/components/**` may not import `@/server/**` or `@/bot/**` at
    runtime (type-only imports stay allowed because they are erased; the
    `HeaderAccount` Server Component is the one explicit exemption); `src/app`,
    `src/server` and `src/lib` may not import `@/bot/**`.
  - A test runs the bot module graph in a real Node process through `tsx`, where
    `server-only` really throws (the Vitest alias to a stub would hide a
    violation), plus a control import of `@/server/db` that must throw.
- **Consequence:** one place builds the Prisma client for both processes. The
  guard is mechanical (lint plus a real-Node import test) instead of a convention.

<a id="adr-026"></a>

## ADR-026: Bot runtime: discord.js 14.27.0, tsx, minimal intents, separate process

- **Decision:**
  - `discord.js` 14.27.0 (exact pin) and `tsx` 4.23.15 (dev dependency, exact).
    The bot is not part of `next build` or `next dev`; nothing starts it on
    install.
  - Scripts: `npm run bot:dev` (`tsx watch`) and `npm run bot:start`, both with
    `--env-file-if-exists=.env` (Node 24 flag; verified to be forwarded by
    `tsx`, and a missing file only prints a note, so production can use real
    environment variables). `tsconfig` includes `src/bot`, so `npm run typecheck`
    covers it; `tsx` resolves the `@/*` alias from `tsconfig`.
  - Intents are exactly `Guilds` and `GuildMessages`. `MessageContent`,
    `GuildMembers` and `GuildPresences` (privileged, not needed) are not
    requested. The message cache is disabled (`MessageManager: 0`): messages are
    processed as they arrive and never retained.
  - Reconnection is left to discord.js; the bot only logs shard events. Exit
    codes: 0 clean shutdown, 1 runtime failure (invalid token via the
    `TokenInvalid` error, unhandled error), 2 invalid configuration. SIGINT and
    SIGTERM (and unhandled errors) trigger one graceful shutdown: stop the
    heartbeat, flush the buffer with a timeout, `client.destroy()`,
    `$disconnect()`. A second signal exits immediately.
  - Structured JSON-line logs on stdout. Fields are scrubbed (sensitive keys,
    token-shaped strings, credentialed URLs); only counts, reasons and
    allowlisted guild ids are logged, never message content or payloads.
  - Layout: `config.ts`, `client.ts`, `handlers/` (thin: map discord.js objects to
    ids and delegate) and `services/` (no discord.js imports; they take a narrow
    `BotRepository` interface, so they are unit-tested with an in-memory fake).
- **Consequence:** the web app and the bot share one package and one database but
  have separate lifecycles and separate failure modes.

<a id="adr-027"></a>

## ADR-027: Message ingestion: allowlist, metadata only, idempotent batches

- **Decision:**
  - **Allowlist, fail closed.** `DISCORD_GUILD_ALLOWLIST` (comma-separated server
    ids, 17 to 20 digits, trimmed, deduplicated; an invalid entry is a startup
    error that names its position, not its value). When empty or missing the bot
    still logs in (to verify the token) but processes and writes nothing, and says
    how to fix it. A guild also needs an existing NEXUS `Community`; the bot never
    creates communities.
  - **Data minimization.** One function reads a message and only these fields:
    `id`, `guildId`, `channelId`, `author.id`, `author.bot`, `createdTimestamp`,
    plus `webhookId` and `system` to skip webhook and system messages.
    `content`, `embeds`, `attachments`, `components`, `mentions` and `stickers`
    are never touched. Ignored: DMs, bot authors, webhooks, system messages,
    non-allowlisted guilds, guilds without a community. Rejections are counted per
    reason and logged in aggregate.
  - **Schema** (migration `20261029000000_bot_activity`, additive):
    `MessageEvent` (`message_events`): `id`, `communityId`, `discordMessageId`
    (unique), `discordGuildId`, `discordChannelId`, `authorDiscordId`,
    `occurredAt` (message creation time), `createdAt`; indexes
    `(communityId, occurredAt)` and `(communityId, discordChannelId, occurredAt)`.
    The relation to `Community` is `onDelete: Cascade`: deleting a community is not
    a Phase 3 flow, and events must not outlive their community. Removing the bot
    from a guild never deletes events.
  - **Buffered batch writer.** Records are queued and written with one
    `createMany({ skipDuplicates: true })` every 2 s or at 100 items, so Gateway
    resends are idempotent (counted as `skipped`). On a database error the batch
    goes back to the front of the buffer and is retried with exponential backoff
    (1 s doubling to a 30 s cap). The buffer is bounded (5000): when full the
    oldest records are dropped and counted. Shutdown flushes with a timeout and
    reports what is left.
- **Consequence:** a database outage degrades to bounded memory and some dropped
  history, never to a crash or to unbounded growth. The cost of a restart during
  an outage is the buffered, unflushed messages (accepted for an analytics feed).

<a id="adr-028"></a>

## ADR-028: Installation tracking and heartbeat

- **Decision:**
  - `Community.botConnectedAt`: set by the bot (only where it is null) when the
    Gateway confirms it is present in an allowlisted guild that has a community.
    It keeps the first verified presence of the current installation, that is when
    collection started. It is cleared on a real removal. `Community.botLastSeenAt`
    (new): set by the heartbeat. The bot is the only writer of both.
  - On `ready` the bot reconciles: present allowlisted guilds with a community are
    connected and touched; allowlisted communities whose guild is absent (removed
    while the bot was offline) are cleared; non-allowlisted guilds are only counted
    in the log. `guildCreate` connects (it also fires when a guild returns from an
    outage, which keeps the original `botConnectedAt`). `guildDelete` clears only
    when `guild.available !== false`: an unavailable guild is a Discord outage, not
    a removal, and nothing is changed.
  - Heartbeat (default 60 s, `BOT_HEARTBEAT_INTERVAL_MS`, bounded 5 s to 120 s):
    refresh the community cache, connect communities that appeared in NEXUS after
    startup, then ONE `updateMany` of `botLastSeenAt` for the present allowlisted
    communities. It is skipped while the Gateway is not ready and a failing beat
    only logs: the bot never writes "offline"; staleness is derived.
  - `src/lib/bot-status.ts` (no `server-only`, no discord.js) exports
    `BOT_HEARTBEAT_STALE_AFTER_MS = 3 * 60_000` and
    `getBotStatus({ botConnectedAt, botLastSeenAt }, now)` returning
    `not_installed` (no `botConnectedAt`), `offline` (installed but never seen, or
    a heartbeat older than the threshold) or `online`. A heartbeat exactly at the
    threshold is still online; a future-dated one counts as fresh.
- **Consequence:** a crashed bot turns "offline" by itself after three minutes
  without any writer, and an installation that was removed shows "not installed"
  while its history stays in `message_events`.

<a id="adr-029"></a>

## ADR-029: Bot invitation link with minimal permissions

- **Decision:** the Overview's **Invite bot** is a plain link built on the server
  by `buildBotInviteUrl({ clientId, guildId })` (`src/lib/discord-invite.ts`):
  `https://discord.com/oauth2/authorize?client_id=<id>&scope=bot&permissions=1024&guild_id=<guild>&disable_guild_select=true`.
  - `permissions=1024` is `VIEW_CHANNEL` (`1 << 10`) and nothing else: the
    Gateway only delivers message events for channels the bot can see. No Send
    Messages, no Manage *, no Administrator.
  - `scope=bot` only; no `applications.commands` (the bot has no slash commands).
  - The client id is the public OAuth Client ID already used for sign-in
    (`AUTH_DISCORD_ID`), so there is no new variable. Both ids must be snowflakes
    (17 to 20 digits) or the helper returns null; with auth unconfigured the page
    shows a disabled button with the reason. No secret or token can appear in the
    URL (tested).
  - The link opens in a new tab with `rel="noopener noreferrer"`. Opening or
    approving it changes nothing in NEXUS: installation is confirmed only by the
    bot (`botConnectedAt`, ADR-028).
- **Consequence:** the community owner sees exactly what is requested, and a
  compromised bot token can do little more than read metadata of visible channels.
  If a later phase needs more (for example moderation), the permissions integer
  changes in one place and existing installs must re-authorize.
  **Updated in Phase 5:** the integer is now 3072 (View Channels + Send Messages),
  see [ADR-043](#adr-043).

<a id="adr-030"></a>

## ADR-030: The Overview refreshes itself every 30 seconds

- **Decision:** a tiny client component (`AutoRefresh`) calls `router.refresh()`
  every 30 s while the tab is visible. It pauses when `document.hidden`, refreshes
  once when the tab becomes visible again, cleans up on unmount and renders
  nothing (so there is no motion to reduce for `prefers-reduced-motion`). The
  server component re-runs, so status and metrics update with no client-side
  data fetching, no API route and no websocket.
- **Why not polling an API or SSE:** the numbers are cheap indexed counts, 30 s
  is well below the 3-minute offline threshold, and a refresh reuses the existing
  authorization path (`requireUser` + `getActiveCommunity`).
- **Consequence:** an open Overview costs about two requests a minute; a hidden
  tab costs none.

<a id="adr-031"></a>

## ADR-031: Overview data: honest activity summary

- **Decision:**
  - `getOverviewData(userId)` (`src/server/activity`) gets the community **only**
    from `getActiveCommunity(userId)`; the activity queries then receive that id.
    No community returns null (the page redirects to onboarding); a database error
    returns `{ status: "error" }`, which the page renders as an error state
    instead of crashing.
  - `getCommunityActivitySummary` returns `totalEvents`, `last24h`, `last7d`,
    `activeAuthors7d`, `firstEventAt`, `lastEventAt`. Counts use the
    `(community_id, occurred_at)` index; active authors are one
    `COUNT(DISTINCT author_discord_id)` over the last 7 days, so author ids never
    leave the database. `getRecentActivity` returns the newest events as ids and
    time only (limit clamped to 50).
  - Activity is queried only when the bot is installed. Labels are literal
    ("Messages recorded, since <collection start>", "Last 24 hours", "Last 7
    days", "Active authors"): no deltas and no comparisons, because there is no
    previous period to compare with yet.
  - Recent activity shows time (UTC), channel id and author id in monospace, with
    the full id in a tooltip. Resolving names would need extra Discord calls and
    privileges and is left to Phase 4.
  - Onboarding guild cards use the same status (`getEligibleGuilds` returns
    `botStatus`; `botConnected` stays as `botStatus !== "not_installed"`).
- **Consequence:** the figures are real but modest; totals also include events
  from a previous installation of the bot (history is kept on removal).

<a id="adr-032"></a>

## ADR-032: Daily aggregates, UTC days and a per-community watermark

- **Context:** Phase 4 needs history longer than the raw `message_events` can be
  kept, without ever counting a message twice or losing it.
- **Decision:**
  - Two additive tables, both keyed by UTC calendar day (`DATE`):
    `community_daily_activity (community_id, day, message_count, author_count,
aggregated_at)` and `channel_daily_activity` (the same plus
    `discord_channel_id`). `CHECK` constraints: counts >= 0 and `author_count <=
message_count`. Counts only, no author ids. `author_count` is distinct
    **within the day**; it is never summed to get distinct authors over a range.
  - `communities.analytics_finalized_through` is the watermark **W** (a `DATE`,
    null = nothing finalized) and `communities.analytics_aggregated_at` is the last
    successful aggregation. Only the bot writes both.
  - The calculation rule, used by every read: days **<= W** come only from the
    aggregate tables, days **> W** (today included) only from raw events. All-time
    messages = `SUM(community_daily_activity.message_count WHERE day <= W)` + `COUNT(raw
WHERE occurred_at >= (W + 1 day) 00:00Z)`. A day is never read from both
    sources, so the figure is identical before and after the watermark moves.
  - UTC everywhere (`src/lib/utc-day.ts`): `message_events.occurred_at` is a
    `timestamp` that holds UTC, so the UTC day in SQL is `occurred_at::date`. Today
    is never finalized.
  - Aggregate rows are kept indefinitely; no code deletes them. Only days that
    have raw events get a row (no zero rows are written).
- **Consequence:** the dashboard stays correct while aggregation lags (days after W
  are read raw), and retention (ADR-034) can delete raw rows of finalized days
  without changing any total. Zero-filling for charts happens in the UI only.
  Migration `20261030000000_analytics` is additive.

<a id="adr-033"></a>

## ADR-033: Aggregation job: one transaction, advisory lock, late events

- **Decision:** `createAggregationService` (`src/bot/services/aggregation.ts`)
  aggregates one community per call, in **one transaction** that starts with
  `pg_advisory_xact_lock(hashtext('nexus:analytics:' || communityId))`. The lock
  serialises concurrent runs, also across processes, and is shared with retention.
  W is read after the lock is taken.
  - Days recomputed = (a) every day from W + 1 (or the earliest raw day when W is
    null) through yesterday, which covers catch-up after downtime and the first
    backfill, plus (b) days <= W that received events whose `created_at` is later
    than the previous `analytics_aggregated_at` minus 10 minutes (the margin
    covers in-flight inserts). Part (b) is limited to days >= the retention cutoff:
    an older day may be partly purged, and recomputing it could overwrite a valid
    aggregate with a smaller one. Catch-up days (a) are not limited by the cutoff.
  - The recompute is one statement per run (a CTE inserting channel rows, then
    the community rows) with `GROUP BY` / `COUNT(DISTINCT)` in PostgreSQL and
    `ON CONFLICT DO UPDATE`. Nothing is loaded into memory, one snapshot keeps the
    channel rows and the community row of a day consistent, and a retry is
    idempotent. Then `analytics_finalized_through = max(W, yesterday)` and
    `analytics_aggregated_at = now`. A failed transaction changes nothing.
  - Dates travel as ISO strings cast to `timestamp` in SQL, so the `Z` suffix is
    ignored on purpose (the column holds UTC).
- **Consequence:** a re-run, two concurrent runs and a crash in the middle all
  converge to the same rows. Known edge: an event for a day that crosses the
  retention cutoff, accepted before midnight UTC and flushed after, makes that day
  impossible to recompute (see ADR-034).

<a id="adr-034"></a>

## ADR-034: Raw-event retention with verified deletion

- **Decision:** `createRetentionService` (`src/bot/services/retention.ts`)
  deletes raw `message_events` of a community only after the bot has aggregated
  that community successfully in the same pass.
  - `MESSAGE_EVENT_RETENTION_DAYS`: default 30, minimum 30, maximum 365, validated
    by hand in `src/bot/config.ts` like `BOT_HEARTBEAT_INTERVAL_MS` (not Zod). The
    30-day floor is what the web's 7/30-day raw-only reads rely on.
  - Deletable = `occurred_at < min(today - retentionDays, (W + 1 day))`, all at
    00:00Z. With no watermark nothing is deleted; today is never deleted.
  - Verification per deletable UTC day: the community aggregate row exists, the raw
    count is **<=** the aggregate count (not equal: bounded batches can leave a day
    partially deleted between runs, and more raw rows than the aggregate means the
    aggregate is stale), and the channel rows add up **exactly** to the community
    row. Any failing day: nothing is deleted for that community, a
    `retention_skipped` warning is logged (counts only, no ids) and raw data stays.
  - Verification and deletion run in one transaction under the same advisory lock
    as aggregation, so the two can never interleave. Deletes are batches of 5000,
    at most 20 per run, resumable on the next run. Communities, memberships and
    aggregate rows are never deleted.
  - Ingestion refuses events older than the cutoff (rejection reason `too_old`),
    so a day that was already purged cannot get a late raw row.
- **Consequence:** data is never lost because of a wrong or missing aggregate; the
  failure mode is keeping more raw data. Known edge: an event for a day that
  crosses the cutoff, accepted before midnight UTC and flushed after, can make that
  day un-recomputable, so retention logs `retention_skipped` for that community
  until someone fixes it by hand. The data is kept in the meantime.

<a id="adr-035"></a>

## ADR-035: Scheduler for the analytics jobs

- **Decision:** `createAnalyticsMaintenance`
  (`src/bot/services/analytics-maintenance.ts`) is started from the ready handler
  after the installation reconcile. It runs a catch-up pass at once, then every 15
  minutes (`setInterval`, unref'd). It is single-flight: a tick that overlaps a
  running pass is skipped. Each pass first runs the `beforeRun` hook (the channel
  sync, ADR-036; a failure only logs), then, for each community in the bot's
  cache, aggregation and then retention. A failure for one community is logged
  (`analytics_community_failed`, with the stage) and does not stop the others;
  retention is skipped for a community whose aggregation failed.
- On shutdown `stop(10 s)` clears the timer and awaits the run in flight (it
  finishes its current community; none starts afterwards), before the message
  buffer is flushed.
- Only the bot process aggregates or deletes. Nothing destructive runs in Next.js
  or at build time. Logs carry counts and community ids, never author ids.
- **Consequence:** no new infrastructure (no queue, no cron). With several bot
  processes the advisory lock keeps runs correct; running them is not a supported
  setup yet.

<a id="adr-036"></a>

## ADR-036: Channel names from the Gateway cache

- **Decision:** `discord_channels (discord_channel_id PK, community_id,
discord_guild_id, name, type, deleted_at, updated_at)` stores labels only. The
  bot fills it from the guild cache that the existing `Guilds` intent already
  provides: text, announcement, voice and stage channels and threads, no
  categories or forums. `syncAll` runs at the start of every maintenance pass
  (which also heals missed events); `guildCreate` syncs one guild; channel and
  thread create/update upsert, delete sets `deleted_at` and keeps the name. No
  REST calls, no new intents, failures only log.
- The web resolves names from this table, scoped to the community, and falls back
  to the channel id when there is no row.
- **Consequence:** intents stay exactly `Guilds` + `GuildMessages`. A channel the
  bot has never seen shows its id. `GuildMembers`, joins/leaves and message content
  remain out of scope.

<a id="adr-037"></a>

## ADR-037: Analytics read side and `/analytics`

- **Decision:** one set of functions (`src/server/activity/queries.ts`, pure
  helpers in `pure.ts`, the shared loader in `context.ts`) serves both Overview
  and `/analytics`. The community comes only from `getActiveCommunity(userId)`; the
  page reads `?range=7|30|90` (Zod, default 30, anything else becomes 30).
  - All-time messages follow the ADR-032 rule. **Last 24 hours** = raw events with
    `occurred_at > now - 24 h` (exclusive). **Last 7 days** = today plus the 6
    previous UTC days (hybrid count). **Active authors (7 days)** = exact
    `COUNT(DISTINCT)` on raw over those same 7 days.
  - Daily series: per day from the aggregate when day <= W, from raw otherwise,
    zero-filled **in the UI only**. Channel breakdown: hybrid counts with share %;
    per-channel distinct authors are exact (raw) for 7 and 30 days and `null`
    ("-") for 90, because daily author counts cannot be added. Hour-of-day x
    weekday heatmap: raw only, UTC, Monday first, capped at 30 days.
  - Staleness note: after 01:00 UTC when W is older than yesterday, or when W or
    `aggregatedAt` is null while raw events older than today exist. The numbers stay
    correct meanwhile, because days after W are read raw.
  - Raw timestamp parameters on the web side rely on the database session time zone
    being UTC (the Docker default); the bot casts ISO strings explicitly.
  - Page: KPIs, daily messages and daily distinct-author charts (the demo's
    `MessageActivityChart` generalised with `dataKey` / `color`; `/demo` is
    unchanged and still synthetic), channel table, heatmap, 25 recent events with
    channel names, a coverage panel and the states not installed, offline, stale,
    empty, error and loading. Copy says the figures are recorded activity, not the
    full Discord history, that a zero day may mean the bot was offline, and that
    times are UTC. Analytics is `available` in the sidebar; Overview keeps its
    layout and uses the same functions (ADR-031 still describes its states).
- **Consequence:** the two pages cannot disagree. Explicitly **not** built: member
  growth, churn, joins/leaves, retention cohorts. They need the `GuildMembers`
  privileged intent and are a later decision.

<a id="adr-038"></a>

## ADR-038: Integration tests against a disposable PostgreSQL database

- **Decision:** SQL-heavy code (aggregation, retention, the raw queries, channel
  upserts) is tested against a real PostgreSQL. `tests/integration/*.int.test.ts`
  use `tests/helpers/test-db.ts`: the URL is `TEST_DATABASE_URL`, or `DATABASE_URL`
  with the database name replaced by `nexus_test` (never the dev database). Each
  suite is wrapped in `describe.skipIf(!hasTestDatabase)` and empties the tables
  with `TRUNCATE ... CASCADE` before every test. `npm run test:db` loads `.env`
  and runs only that folder, without file parallelism. Plain `npm test` does not load
  `.env`, so the suites skip and it still needs no database (if `DATABASE_URL` is
  exported in the shell they run, and fail when `nexus_test` does not exist or is
  not migrated).
- **Consequence:** the in-memory fake of the Prisma client stays for unit tests;
  the integration suite is the only check that the SQL itself is right. Setup is
  documented in [PROGRESS.md](PROGRESS.md) (Phase 4).

<a id="adr-039"></a>

## ADR-039: Automation rules: one trigger, one action, one run per UTC day

- **Context:** Phase 5 is an MVP of the rule engine. It must be safe to run
  unattended (no spam, no double posts) before it grows more triggers.
- **Decision:**
  - Two additive tables (migration `20261031000000_automations`):
    `automation_rules` (community, creator, `name` unique per community,
    `enabled`, `trigger_type`, `trigger_config` JSON, `action_type`,
    `action_config` JSON) and `automation_executions` (ADR-040). Both cascade with
    the community; `created_by_id` / `resolved_by_id` become null if the user is
    deleted. `discord_channels.bot_can_send` is new (ADR-043).
  - The only trigger is `MESSAGE_THRESHOLD`: the **recorded** raw `message_events`
    of the rule's community in the current UTC day `[00:00Z, next 00:00Z)`, with
    an optional channel filter, reach `threshold` (1 to 100000). The only action
    is `SEND_CHANNEL_MESSAGE`: a fixed text of 1 to 2000 characters in a text or
    announcement channel of the same community. No templates, no variables, no
    mentions.
  - `src/lib/automations.ts` holds the Zod schemas, the limits and the error
    codes. The web validates with them on write and the bot **re-validates on
    every read**: a row that fails is skipped with `automation_rule_invalid`
    (config JSON is never trusted just because it is in the database).
  - "Recorded messages only": the count is what the bot saw while it was running
    and could see the channel. A bot that was offline or not installed counts
    nothing; no history is read from Discord and no new intent is added. Raw
    events of today always exist (retention never touches today).
  - The window is the UTC day of evaluation. A rule fires at most once per UTC
    day; **editing a rule does not reset today's execution**, and the count
    restarts at 00:00 UTC.
- **Consequence:** the behaviour is easy to explain and to test. Not built: other
  triggers (joins, keywords, inactivity), other actions (roles), templates,
  dry-run, per-rule time windows.

<a id="adr-040"></a>

## ADR-040: Idempotent executions and the UNCERTAIN state

- **Context:** a Discord message cannot be un-sent, and "the request timed out"
  does not mean "it was not posted".
- **Decision:**
  - **Idempotency.** `automation_executions.idempotency_key` is
    `<ruleId>:<YYYY-MM-DD>` (`executionKey`, UTC) and is UNIQUE in PostgreSQL. The
    bot claims the day with `INSERT ... ON CONFLICT (idempotency_key) DO NOTHING
RETURNING id`; no row means another evaluator owns it. So there is at most
    one execution per rule per UTC day, also with concurrent evaluators or two bot
    processes. Every later transition is a conditional single-statement `UPDATE`
    (`WHERE id = ... AND status = ...`), so two writers can never both win.
  - **States.**
    - `PENDING`: claimed, nothing sent. Stale after 5 minutes (a crash before
      sending): safe to resume, re-claimed with a conditional update.
    - `RUNNING`: the send is in flight. `PENDING -> RUNNING` also requires, in the
      same statement, that the rule is still enabled, and increments `attempts`.
      Stale after 5 minutes (a crash mid-send) it becomes `UNCERTAIN` /
      `INTERRUPTED`, never resumed.
    - `SUCCEEDED`: Discord confirmed; the message id is stored.
    - `FAILED`: a definite failure, `retryable` or not. A retryable one is
      re-claimed on later passes while `attempts < 3` (`MAX_SEND_ATTEMPTS`), in the
      same UTC window only.
    - `UNCERTAIN`: no confirmation. **Never retried automatically**, because the
      message may exist.
  - On a re-claim the rule's **current** channel is used (`discord_channel_id` is
    updated when the execution goes to `RUNNING`). A rule paused between the claim
    and the send ends as `FAILED` / `RULE_DISABLED`, retryable, so re-enabling it
    the same day may continue.
  - **Resolution.** In the UI an OWNER or ADMIN resolves an `UNCERTAIN` execution
    once. **Mark as sent** -> `SUCCEEDED` with `resolvedAt` / `resolvedById`.
    **Allow a retry** -> `FAILED`, `retryable`, only while it is still the
    execution's own UTC day and `attempts < 3` (otherwise refused). On a past day
    a retry is not offered and only the resolution is recorded, since a retry
    would post a stale message. The update is conditional (`status = UNCERTAIN`
    and `resolved_at IS NULL`), so two admins cannot both decide.
  - The stored `error_message` is a copy of the fixed text for the code; the web
    never reads it and renders the text from `EXECUTION_ERROR_MESSAGES[code]`.
- **Consequence:** the failure mode is "an admin has to look", never "posted
  twice". Known limit: if recording the result fails after a successful send, the
  execution turns `UNCERTAIN` after 5 minutes and the Discord message id is lost.

<a id="adr-041"></a>

## ADR-041: Send safety: pre-checks, error classification, REST without retries

- **Decision:**
  - **No pings.** The send passes `allowedMentions` with an empty `parse` list, so
    no user, role, `@everyone` or `@here` mention is resolved, whatever the text
    says. The target must be a text (0) or announcement (5) channel of the same
    community, checked when the rule is saved and again before each send.
  - **Pre-send checks use the Gateway cache only (no REST).** In order: the
    channel is a non-deleted `discord_channels` row of the rule's community
    (`CHANNEL_NOT_FOUND` / `CHANNEL_NOT_IN_COMMUNITY`); the guild is cached,
    available and the bot's own member is cached (`GUILD_UNAVAILABLE`,
    retryable); the channel is in the cache and belongs to that guild; its type is
    sendable (`CHANNEL_NOT_SENDABLE`); `permissionsFor(me)` has View Channel and
    Send Messages (`MISSING_PERMISSIONS`). A pre-send failure is `FAILED` and also
    **counts as an attempt**, so a guild outage cannot retry forever.
  - **Outcome classification** (`classifySendError`), by whether Discord answered:

    | Outcome                               | Status      | Code                  | Retryable |
    | ------------------------------------- | ----------- | --------------------- | --------- |
    | 429 or `RateLimitError`               | `FAILED`    | `RATE_LIMITED`        | yes       |
    | 403, code 50013 or 50001              | `FAILED`    | `MISSING_PERMISSIONS` | no        |
    | 404 or code 10003                     | `FAILED`    | `CHANNEL_NOT_FOUND`   | no        |
    | any other 4xx                         | `FAILED`    | `DISCORD_ERROR`       | no        |
    | 5xx                                   | `UNCERTAIN` | `SEND_UNCONFIRMED`    | no        |
    | timeout, network error, anything else | `UNCERTAIN` | `SEND_UNCONFIRMED`    | no        |
    | rule paused between claim and send    | `FAILED`    | `RULE_DISABLED`       | yes       |

    A 4xx other than 429 proves the message was not posted; a 5xx or silence does
    not. Nothing is retried inside the same pass. At most 3 attempts per
    execution, across passes.

  - **`createBotClient` sets `rest.retries: 0`.** `@discordjs/rest` would
    otherwise retry 5xx and network errors itself, and a retried `send` can post
    twice. The bot makes no other REST calls that need retries.
  - **`rest.rejectOnRateLimit: ["/channels/"]`.** Otherwise a 429 sleeps inside
    the pass for `Retry-After`; instead it surfaces, is recorded as `RATE_LIMITED`
    and is tried again on a later pass.

- **Consequence:** an unanswered send is recorded and left to an admin. The
  cache-only checks see a permission change without extra calls; the Discord
  answer to the send itself remains the final authority.

<a id="adr-042"></a>

## ADR-042: Automation evaluator in the bot process

- **Decision:** `createAutomationEvaluator`
  (`src/bot/services/automation-evaluator.ts`, persistence in
  `automation-repository.ts`, discord.js adapters in
  `handlers/automation-discord.ts`) is started from the ready handler after the
  analytics scheduler.
  - A catch-up pass at once, then every 60 s (`setInterval`, unref'd). It is
    single-flight (an overlapping tick is skipped) and independent of message
    handling. A pass takes the enabled rules of the communities in the bot's cache
    (allowlisted and known to NEXUS), oldest first. A rule whose saved config is
    invalid is skipped (`automation_rule_invalid`). An error on one rule is logged
    (`automation_rule_failed`) and does not stop the others.
  - Per rule: look at today's execution (`decideExecution`, pure); with none,
    count the recorded messages and claim when the threshold is reached
    (ADR-040); then pre-checks, `PENDING -> RUNNING`, send, record the result
    (ADR-041).
  - Everything outside is injected (repository, sender, channel access, clock,
    community list), so the logic is tested with a fake sender and a fake clock.
  - Shutdown: `stop(10 s)` clears the timer and **awaits the pass in flight**
    (`automation_stop_timeout` if it does not finish) before the message buffer is
    flushed and the client is destroyed, so a send in flight is recorded first.
  - Logs: `automation_run_started` / `automation_run_finished` (counts and
    duration), `automation_executed` (rule id, community id, status, error code,
    attempts), `automation_rule_invalid`, `automation_rule_failed`,
    `automation_run_failed`. Never the message text and never author ids.
- **Consequence:** no queue or cron infrastructure. With several bot processes the
  idempotency key and the conditional updates keep it correct; running them is not
  a supported setup yet. Rules fire only while the bot runs and sees the
  community.

<a id="adr-043"></a>

## ADR-043: Bot permissions: Send Messages and a `bot_can_send` hint

- **Decision:**
  - `BOT_INVITE_PERMISSIONS` (`src/lib/discord-invite.ts`) is now **3072**: View
    Channels (`1 << 10` = 1024) plus Send Messages (`1 << 11` = 2048). Nothing
    else: no Manage \*, no Administrator, no `applications.commands`. This
    supersedes the `permissions=1024` of ADR-029.
  - Changing the URL does **not** change servers the bot is already in. The
    Overview install panel lists both permissions, and the `/automations`
    permissions panel says that an existing install must re-open the invite link
    and authorize it, or the NEXUS bot role must get Send Messages in Server
    Settings. Channel permission overrides can still deny it per channel.
  - `discord_channels.bot_can_send` (`BOOLEAN NULL`) is computed on channel sync
    from the Gateway cache: View Channel and Send Messages through
    `permissionsFor(me)`; `NULL` when unknown (own member not cached) or not
    applicable (threads). A guild is re-synced on `GuildRoleUpdate` and on
    `GuildMemberUpdate` of the bot itself; the 15-minute analytics pass re-syncs
    every guild and heals a missed event. Intents stay exactly `Guilds` +
    `GuildMessages`.
  - The column is a **hint for the rule editor** ("the bot can't post here" /
    "unknown"). The bot re-checks live before every send (ADR-041).
- **Consequence:** no permission is requested beyond what the one action needs.
  Known limits: `guild.members.me` must be in the cache under the `Guilds` intent
  (not yet checked against live Discord); role-update bursts trigger one re-sync
  each, with no debounce.

<a id="adr-044"></a>

## ADR-044: Automations web: access, validation, limits and tests

- **Decision:**
  - Routes `/automations` (how rules work, the permissions panel, the rule list
    and the 50 latest executions), `/automations/new` and
    `/automations/[id]/edit`, with loading and error states. `/automations` is
    `available` in the nav; nested pages keep the section title in the header.
  - **Access:** `requireUser()` in every page and server action, the community
    only from `getActiveCommunity(userId)` (never from the client), and only the
    roles `OWNER` and `ADMIN` may view or manage; others see a "not allowed"
    state. Every rule or execution read or write is scoped by `{ id, communityId }`,
    so another community's id is "not found". With the bot not installed the page
    reuses the install panel.
  - **Validation:** the form and the server action share `ruleInputSchema`. Both
    channel ids must be non-deleted `discord_channels` rows of the active
    community and the action channel type must be 0 or 5; free-typed ids are never
    accepted, and with no known channels the page asks the user to start the bot.
    The rule name is unique per community (a friendly error, which also stops a
    double submit). At most 25 rules per community.
  - Shortcut: the 25-rule cap is count-then-create, so a race can overshoot it by
    one or two. It is a guard rail, not a quota.
  - The history shows status, recorded count and attempts, with the text for the
    error **code**; the stored `error_message` is never displayed. The Discord
    message id is plain text (no link). Delete asks for a second confirmation and
    removes the rule's executions with it (cascade).
  - Tests: unit tests with Discord mocked (`tests/bot/automation-*.test.ts` plus
    server, feature and page tests) and two integration suites for a disposable
    PostgreSQL (ADR-038): `tests/integration/automation-evaluator.int.test.ts`
    (the bot's SQL) and `tests/integration/automations-web.int.test.ts` (web
    mutations and queries).
- **Consequence:** the web never sends to Discord; it only edits rules and
  resolves uncertain executions. Real Discord behaviour is untested until the
  manual run recorded in [PROGRESS.md](PROGRESS.md) (Phase 5).

<a id="adr-045"></a>

## ADR-045: XP model: rules, levels, data and privacy

- **Context:** Phase 6 gives members XP and levels from recorded activity. It must
  be simple to explain, hard to farm, cheap to read, and must not store more about
  people than the leaderboard needs.
- **Decision:**
  - **Settings per community** (`community_engagement_settings`, no row = XP off
    with the defaults): `enabled` (default false), `xp_per_message` 1 to 100 (10),
    `cooldown_seconds` 10 to 3600 (60), `daily_xp_cap` 100 to 5000 (500) and
    `enabled_at`. The ranges live in `src/lib/engagement.ts` (Zod, shared by web
    and bot) and are repeated as `CHECK` constraints in the migration, so a bad
    value cannot reach the table by any path.
  - **A message earns XP only if all of this holds:** it passed the usual
    `classifyMessage` (no bot, webhook, system or DM message; allowlisted server;
    existing community; not too old); its `message_events` row was inserted by
    that same transaction (a duplicate delivery never earns XP); the settings row
    is `enabled` and valid; `occurredAt >= enabledAt`; the cooldown has passed;
    and the UTC day's cap is not reached.
  - **No retroactive XP.** `enabled_at` is set to `now` when XP goes from off to
    on and kept while it stays on (re-saving does not move it; switching it off
    keeps the old value until the next off to on). Messages from before
    `enabled_at` never count, even if delivered late or retried. An enabled row
    with a null `enabled_at` is treated as invalid: no XP is awarded and the bot
    logs `xp_settings_invalid` (community id only, once per batch), because
    without a cutoff nothing can be proven non-retroactive. Settings that fail
    the Zod ranges are treated the same way.
  - **Cooldown** is measured from the `occurredAt` of the member's last _awarded_
    message (`last_awarded_at`), not from when the bot processed it. The boundary
    awards (`occurredAt - last_awarded_at >= cooldown`). A message that earns
    nothing (cooldown, cap) does not move `last_awarded_at`. A message older than
    `last_awarded_at` (out of order) earns nothing. Consequence: if two concurrent
    batches commit in the reverse order of their messages, the earlier message can
    lose its award; the system awards slightly less in that case, never more.
  - **Daily cap:** the day is the UTC day of `occurredAt`. The award is
    `min(xp_per_message, daily_xp_cap - xp already that day)`, so a member never
    exceeds the cap, and a clamped award is smaller than `xp_per_message`; zero
    or less earns nothing.
  - **Levels are derived, never stored.** Total XP for level N is
    `100 x (N - 1)^2` (level 1 at 0, level 2 at 100, level 3 at 400, ...).
    `levelForXp` returns `level`, `totalXp`, `currentLevelXp`, `nextLevelXp`,
    `xpIntoLevel`, `xpRemaining` and `progressPercent` (0 to 100, rounded down to
    one decimal). The float square root is corrected with integer checks so
    thresholds are exact; negative or non-finite input counts as 0 XP. Changing
    the curve later needs no migration.
  - **Tables:** `community_member_experience` (one row per member: `username`,
    `total_xp`, `last_awarded_at`, composite primary key, index on
    `(community_id, total_xp DESC, author_discord_id)`) and
    `community_member_daily_experience` (one row per member and UTC `DATE`: `xp`,
    `awards`; index on `(community_id, day)`). All three tables cascade when the
    community is deleted. Rows are written only for members who earned XP.
  - **Privacy:** the only new personal data is the Discord **username**, read from
    `message.author.username` (never `globalName`, avatar, member or content). It
    is kept in memory in the batch buffer and written only to
    `community_member_experience.username` as a display snapshot. It is never
    stored in `message_events` and never logged. There is no per-message XP
    ledger: only totals and per-day sums, so XP cannot be traced back to messages.
  - **Retention:** the XP tables do not depend on `message_events`. The 30-day
    raw-event deletion (ADR-032 to ADR-034) does not touch them, so total XP and
    the daily XP rows survive it. Daily XP rows are kept indefinitely (a known
    limit; at most one small row per active member per day).
- **Consequence:** the rules are explainable in a few lines and each is covered by
  a pure test (`computeXpAwards`). Known limits: only messages the bot records
  count; there is no backfill; while the bot is offline nothing is earned;
  deleting a Discord message does not take back its XP (deletions are not
  collected); the username updates only when the member next earns XP, so a
  rename shows late; cooldown anchoring on `occurredAt` can award slightly less
  under reverse-order concurrent commits.

<a id="adr-046"></a>

## ADR-046: XP is awarded in the same transaction as the message events

- **Context:** the batch writer already guarantees at-least-once delivery with an
  idempotent insert (ADR-027). XP must be awarded exactly once per stored message,
  also with retries, duplicate deliveries and more than one bot process.
- **Decision:** `insertMessageEvents` (`src/bot/services/repository.ts`) runs in
  one `db.$transaction(..., { timeout: 15_000 })`:
  1. `messageEvent.createManyAndReturn({ skipDuplicates: true, select })` with an
     explicit field mapping, so only newly inserted rows come back and the
     username can never reach `message_events`. If nothing was inserted, return 0.
  2. One query loads the settings of the affected communities (`enabled = true`).
     Each row is re-validated with `engagementSettingsSchema`; an invalid row, or
     one with a null `enabledAt`, is skipped with the `xp_settings_invalid`
     warning.
  3. For each valid community, in **sorted id order**, take
     `pg_advisory_xact_lock(hashtext('nexus:xp:' || communityId))`. This
     serializes batches (also from two bot processes) that award XP in the same
     community; the sorted order prevents deadlocks between batches that touch
     several communities. The lock is released with the transaction.
  4. **After the lock**, load the members' `last_awarded_at` and the (member, day)
     sums: one query each per community, no per-event queries. State read before
     the lock could be stale.
  5. `computeXpAwards` (`src/bot/services/xp.ts`, pure, no I/O) sorts the events
     by `(occurredAt, discordMessageId)`, applies the rules of ADR-045 and returns
     the awards. The repository then upserts the member row (`total_xp` and the
     day rows with `increment`, username and `last_awarded_at` set).
  6. Return the number of inserted events, so `BotRepository.insertMessageEvents`
     keeps its `Promise<number>` contract and the batch writer is unchanged.
- **Consequence:** any error rolls back the events **and** their XP; the batch
  writer retries the whole batch later, the events are new again, and XP is
  awarded exactly once. A duplicate batch awards nothing the second time. The
  integration suite (`tests/integration/xp.int.test.ts`) checks this against
  PostgreSQL: duplicates, concurrent identical and overlapping batches, rollback
  and retry, the daily cap across batches, tenant isolation. The cost is one
  longer transaction per batch (at most 100 messages) and, per community, a short
  serialization of XP writes. Per-member upserts are accepted at that batch size.
  `createPrismaBotRepository(db, logger)` now takes the logger for the warning.

<a id="adr-047"></a>

## ADR-047: Leaderboard read side, access and settings

- **Decision:**
  - **Access:** `requireUser()` in the page and the action; the community only
    from `getActiveCommunity(userId)` (through `loadActivity`), never from the URL
    or the form. **Every member** of the community can view `/leaderboard`; only
    `OWNER` and `ADMIN` see and may use the settings form
    (`canManageEngagement`, the same rule as automations). With the bot not
    installed the page reuses the install panel; an offline bot shows the status
    panel. There is no public leaderboard.
  - **Query string:** only `?period=lifetime|7d|30d` and `?page=N`, parsed by
    `parseLeaderboardParams` (`src/lib/leaderboard-params.ts`). Anything invalid
    falls back to `lifetime` and page 1; the page size is 25 and the deepest page
    is 100 (2 500 members).
  - **Windows and order:** `lifetime` reads `community_member_experience` ordered
    by `total_xp DESC, author_discord_id ASC` (one indexed query). `7d` and `30d`
    are the sum of `community_member_daily_experience.xp` for the UTC days from
    `startOfUtcDay(now) - (days - 1)` through today, so **today is included**
    (7d = today and the 6 days before). One grouped query orders by
    `sum(xp) DESC, author_discord_id ASC`, then one query fetches the usernames
    and total XP of exactly the members on the page. No N+1. Ties always break by
    Discord id, so pages never overlap or skip. Each query asks for one extra row
    to know whether a next page exists, without a count query.
  - **Rows** show rank, username, level, total XP, a progress bar to the next
    level (a `progressbar` with an accessible name and value text; the numbers are
    also in text) and, for 7d and 30d, the XP of the period. Levels come from
    `levelForXp(totalXp)`.
  - **States:** XP off (a notice; admins are told to use the settings), bot not
    installed, bot offline, no one has XP yet, a page past the end, loading
    skeleton, and the shared error state. Members who earned XP remain listed
    while XP is off. The page explains that only messages recorded while XP is on
    count and that nothing is retroactive.
  - **Settings form** (admins): a toggle plus the three numbers, submitted with
    `useActionState` to a server action that sends only those four fields to
    `saveEngagementSettings`, which validates again with
    `engagementSettingsSchema`, checks the role and writes the session
    community's row. `enabledAt` follows ADR-045.
  - Shortcut: `saveEngagementSettings` reads the previous row and then upserts. Two
    simultaneous saves could, at worst, move `enabledAt` later, which only means
    less XP, never more. Upgrade to a locked transaction if it ever matters.
  - Navigation: `/leaderboard` is `available` (Phase 6); `/moderation` moves to
    Phase 7. A role reward when a member reaches a level is listed as not built.
  - Deferred on purpose: role rewards, public leaderboards, and pruning old daily
    XP rows.
- **Consequence:** the page is a small, bounded set of indexed queries per
  request. Real behaviour is untested until the manual run recorded in
  [PROGRESS.md](PROGRESS.md) (Phase 6). Stored Discord OAuth tokens are still not
  encrypted at rest (unchanged).
