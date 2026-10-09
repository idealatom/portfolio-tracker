# Implement the private portfolio tracker

This living ExecPlan follows `/Users/idealatom/.codex/PLANS.md`.

## Purpose / Big Picture

Deliver the English-only responsive portfolio application described in `docs/portfolio-tracker-spec.md`: private accounts, manual assets, conservative DeBank import, USD valuation and immutable history, Google sign-in, invitations, exports, and background refresh on free infrastructure.

## Progress

- [x] (2026-10-08 22:10Z) Read specification and inspected directory: only two source documents, no existing application or Git repository.
- [x] Scaffold SvelteKit static application and verification tooling.
- [x] Implement shared decimal domain logic and behavioral tests.
- [x] Implement PostgreSQL schema, owner isolation, transactional RPCs and isolated database tests.
- [x] Implement protected Edge API, source adapters and bounded refresh coordinator.
- [x] Implement responsive UI and Supabase client state.
- [x] Run typecheck, unit/database/integration tests, production build and browser scenarios: 157 tests, 55 browser cases, zero type errors/warnings, Deno check and static build pass.
- [x] Review all changes, fix actionable findings, simplify and repeat relevant checks.
- [x] Create the authorized free Cloudflare Pages project and capture both supplied public EVM addresses through Browser Run.
- [x] Deploy the final static production build and verify public routes/headers: corrected deployment `252aa6ad` is live at `https://portfolio-tracker-2mw.pages.dev`.
- [x] Connect the supplied empty Supabase project, install the schema, deploy Edge Functions, and configure Vault-backed Cron and production Auth URLs.
- [x] Verify hosted sessions, RLS, concurrent replay and conflicting edits with two disposable users; verify two actual scheduled Cron responses and the connected Pages build.
- [x] Resolve the hosted annual-export database timeout: Edge v3 exported 365 snapshots / 36,500 items in 10.5 seconds; canonical validation and scoped cleanup passed.
- [x] Verify final Edge v6 with 200 current positions and a successful populated daily Cron run; remove and verify all marked fixtures.
- [x] Configure the supplied Google Web client and verify the HTTP 302 authorization redirect with the correct client and callback.
- [x] Verify real Google login, activate the designated operator, and test invitation activation/replay/isolation with disposable users.
- [x] Install the durable Cloudflare token, verify both wallets in Edge, enable DeBank, restrict login to Google and remove the temporary readiness function.
- [x] Fix hosted safeupdate rejection with additive migration `20261009110624_browser_executor_scope`; review/simplify the fix and repeat all 182 tests (14 suites) and typecheck (zero errors/warnings).

## Surprises & Discoveries

The starting directory had no Git repository or running application. The user subsequently authorized creation of Cloudflare Pages and supplied two public EVM addresses; the existing Cloudflare login was sufficient to create `portfolio-tracker` at `portfolio-tracker-2mw.pages.dev`. Supabase access was later supplied and the initial schema was installed only after confirming the target was empty.

The installed current SvelteKit version is 3: configuration belongs in the Vite plugin, environment imports use `$app/env/public`, and package subpath imports replace `$lib`. An immutable production build is used for browser tests because concurrent development sync/build commands can replace generated environment modules.

Live DeBank captures contained valid totals and protocol rows but hid small positions. They are conservatively accepted as incomplete breakdowns. Hosted readiness/resource checks passed for both wallets and automatic import is enabled. Capturing a page is not proof of complete details or permission to enable a paid tier. Hosted PostgREST safeupdate also requires an explicit predicate on the singleton browser-executor update; an additive function migration fixes this without changing stored data.

## Decision Log

- 2026-10-09 follow-up: The user requested a private GitHub repository, freshness checks before DeBank import, and clarification of Browser Run usage. Created `idealatom/portfolio-tracker`, excluded credentials/build/test artifacts, scanned all 82 initial files and pushed the initial commit. Parser v2 now rejects unknown source age and reported age >= five minutes before exposing any totals/positions. Existing loading/error/address/coverage checks still apply; rejected imports preserve prior balances. Reuse one age parser for import validation and existing observation staleness. Seven new regressions failed before the change; all 192 tests and 55 browser scenarios pass afterward, with zero type errors/warnings and successful Deno check. Historical real captures report 9/10 seconds and both pass v2 without spending browser quota. UI now explicitly labels the UTC daily shared budget. No quota/cooldown or existing portfolio data was reset.

- 2026-10-09: Follow the existing detailed specification directly; no additional design approval is necessary. Independent modules have exclusive file ownership for parallel implementation.
- 2026-10-09: A local demo is explicitly enabled by `PUBLIC_DEMO_MODE=true`, isolated from cloud state, and used for repeatable browser tests. Production without Supabase configuration shows setup guidance, never pretend saved data.
- 2026-10-09: Automatic sources requiring unverified redistribution rights or unproven DeBank capture completeness remain operator gated. Manual modes are full first-class paths per specification.
- 2026-10-09: Store composition fingerprints as hashes, use compact chart summaries, and retain detailed snapshots without destructive pruning. A canonical 10-user/365-day benchmark occupied 391.35 MB and produced a valid 26.04 MB export per owner. Hosted Edge memory remains a separate acceptance check.
- 2026-10-09: Independent review identified 11 UI/client issues. Repairs include monotonic response versions, chart-local history, session-bound modal state, deep editing drafts, approximate source precision, explicit partial sync status, icon fallbacks, device-local sign-out, resilient invitation loading and timestamped export names. Public approved instrument metadata is visible before the first position; private restored metadata remains isolated.
- 2026-10-09: The currency catalogue is pinned to official SIX lists (current 2026-09-17, historical 2026-01-01). Historical codes are labeled. Local MIT-licensed SVG flags replace platform-dependent emoji rendering.
- 2026-10-09: The first live Pages smoke test found a redirect loop caused by a wildcard rewrite to `200.html`. Replace it with adapter-static's `index.html` fallback and Cloudflare Pages' native SPA routing, which also leaves static assets directly accessible. This deployment-only failure was not visible in Vite preview; verify the corrected deployment on the actual domain.
- 2026-10-09: The user supplied project `jbiscjsislapgbunqlfs` and a server API key. Read-only API checks succeeded: exposed application routes contain only the default root and `rls_auto_enable`; Google Auth is disabled. This does not establish that every database schema is empty. Management access is required before inspecting full schema and applying migrations; the user chose to place a Personal Access Token in ignored `.env.deploy.local`.
- 2026-10-09: Added modern Supabase key-dictionary support with safe legacy fallback. Opaque secret keys are sent as `apikey`, while authenticated user requests retain their independently verified JWT. Full verification now passes 163 tests in 12 suites and zero type errors/warnings; the actual Deno entry passes. No supplied secret was added to source or public configuration.
- 2026-10-09: Management access confirmed the exact target `jbiscjsislapgbunqlfs` (`portfolio-tracker`, PostgreSQL 17, eu-west-1): zero Auth users, storage objects/buckets and application tables. Initial migration `20261009061126_portfolio_initial` installed 16 tables with RLS and 23 application functions, preserving the default `rls_auto_enable`. No prior user data existed to migrate, replace or back up. A subsequent source-only refinement restricts ACLs by exact function signature; the deployed target had no conflicting overloads and has the same intended privileges.
- 2026-10-09: Supabase Edge `portfolio-api` deployed with official CLI 2.120.0 using API bundling (no Docker or copied source). Application secrets were created only when absent. The random Cron secret is stored in encrypted Vault and Edge secrets. Direct hosted checks returned 401 for anonymous/wrong scheduler credentials, 204 for allowed CORS, and 200 with `idle` for authenticated Cron. The five-minute `portfolio-refresh` job was created without replacing another job. Google is still disabled pending client credentials; DeBank remains gated pending a durable Browser Rendering token and hosted readiness.
- 2026-10-09: A bounded hosted export fixture (100 positions, 365 detailed snapshots, 36,500 items) grew the database from 12.6 MB to 55.8 MB. Export returned HTTP 503. PostgreSQL logs confirm statement timeout at 08:12:17 UTC; the associated Edge worker reported 35 ms CPU and 16.1 MB memory, so the failure occurred before the large payload reached Edge. All marked rows and the Auth user were removed. The local benchmark explicitly ANALYZEs the bulk-loaded tables; the first hosted fixture did not. Investigate the hosted plan and repeat with comparable statistics before changing production SQL or timeouts.
- 2026-10-09: ANALYZE did not resolve the hosted timeout. A direct admin full RPC produced 29,994,091 bytes in 14.4 seconds including HTTP overhead; the inner indexed snapshot aggregate alone measured 5.16 seconds, all shared-buffer hits and no temporary spill. PostgREST 14.18 reported SQLSTATE 57014 in `get_portfolio` at RETURN. Implement export by capturing all immutable snapshot headers once and fetching item details in bounded batches of 20 snapshot IDs through a new service-only RPC. IDs preserve same-timestamp snapshots correctly; CSV needs no historical details. Do not raise global database timeouts. All failed fixtures were cleaned up and no previous user records were affected.

## Outcomes & Retrospective

All source layers are implemented. Latest local verification passed: `npm run check` reported zero errors/warnings and `npm test` passed 182 tests in 14 suites. The earlier full UI verification passed 55 cases across five browser profiles with no uncaught page errors. The actual Edge entry passed `deno check --config supabase/functions/deno.json supabase/functions/portfolio-api/index.ts`. The production build with public Supabase configuration succeeded; its static files contain no supplied server secrets or wallet addresses. Dependency installation/audit reported zero known vulnerabilities.

The independent review and repair cycle is complete; see `docs/ui-review-findings.md` for dispositions. The final simplification removed duplicate icon origins, obsolete emoji flags, redundant registry checks and a duplicated date branch. Real browser verification caught an unhandled lazy chart-import rejection during fast Safari navigation; the error is now handled and all 55 cases passed on rerun.

Production is published at `https://portfolio-tracker-2mw.pages.dev` (connected deployment `a9b1872c`). Live Chromium and mobile WebKit with Russian locale passed all twelve page navigations with English content, no horizontal overflow and zero page errors. The public Supabase configuration is present, the published HTML hash matches the build, and server secrets are absent from the artifacts. A real Google identity is confirmed and activated as the designated operator; password, phone and anonymous login are disabled.

Supabase schema, Edge v6, Vault secrets and Cron are deployed. Real Auth sessions, persistence, RLS and concurrency passed with marked disposable users; cleanup was verified. Review repaired modern-key compatibility, ACL scope including unrelated overloads, operator bootstrap instructions, a replay/version-check race, the hosted annual-export timeout, exact export/import size boundaries, provider attribution and HTTP 204 handling for void RPCs. Additive migration `20261009085356_bounded_snapshot_items` gives only the service role access to bounded immutable item batches. The annual export passed twice with all 36,500 items: the final run transferred a 27,899,207-byte backup in a 31,527,828-byte HTTP response in 18,806 ms, with 857 ms reported worker CPU. The separate 200-position Edge valuation persisted the exact total `246913.5780246913578` in 1,948 ms including transfer. Shutdown memory is not a peak-memory measurement. No global timeout or quota slot was reset.

An actual scheduled invocation created a populated daily snapshot while retaining the original manual observation timestamp. Its false partial FX error exposed the void-RPC bug: 155 rates were saved, but the successful HTTP 204 response was parsed as JSON. That bug is fixed and both FX and DeBank continuation regressions pass. The repeated 09:30 UTC daily check on v6 completed successfully with no source errors and exact USD `100.25`; scheduled HTTP response and authenticated history were correlated. Both real wallets subsequently passed Edge imports (21.587/21.700 seconds including network; 73/69 ms worker CPU), persisting 18/7 positions with incomplete-detail flags. Their browser ledger charged 35.456 seconds. Runtime v8 enables DeBank. Invitation activation, replay rejection, ordinary-user denial and wallet isolation passed. All marked fixtures and temporary probes were removed. Automatic equity/crypto prices still require approved provider terms; manual pricing remains available.

## Context and Orientation

`src/lib/domain` owns shared decimal calculations, data identities, validation, historical comparison and import/export. `src/lib/server` owns specific source adapters and API orchestration. `supabase/migrations` defines data security and atomic operations. `supabase/functions/portfolio-api` is the server entry point. `src/lib/client` owns the Svelte state and backend connection; `src/lib/components` and `src/routes` render ready domain values.

## Plan of Work

Implement shared types first, then independently build domain, database, integrations and UI. Integrate through a single authenticated API returning `PortfolioData`. Exercise realistic workflows in a local demo and SQL behavior in a fresh in-memory PostgreSQL instance. Review the full change set with independent agents and repair all actionable findings before final simplification.

## Concrete Steps

From `/Users/idealatom/projects/portfolio-tracker`: run `npm ci`, `npm run check`, `npm test`, `npx playwright install chromium firefox webkit`, and `npm run test:e2e`. The browser command builds an explicitly local demo and tests desktop Chromium, 360 px Android Chromium, Firefox, WebKit and an iPhone profile with Russian browser locale. Do not run other build/sync commands while its web server starts. Then run `PUBLIC_DEMO_MODE=false npm run build` for deployment. Deploy only `build` using `wrangler pages deploy build --project-name portfolio-tracker --branch main`.

Follow `README.md` for a fresh Supabase project, Google OAuth, server-only secrets, operator bootstrap and Vault-backed Cron. The initial migration is not a reset or repair of an existing database. Obtain the actual project target and inspect it before applying any migration to persistent data.

## Validation and Acceptance

Validate decimal amounts and liabilities, incomplete and stale values, mutually exclusive wallet totals and detailed values, FX direction and age, immutable historical names, composition changes, export/import precision, idempotency, transaction rollback, tenant isolation, inactive-user denial, version conflicts, quota/lease behavior and bounded provider failure. Browser tests cover desktop/mobile add/edit/close/archive/history/settings/import and offline handling. A production static build must contain no service secrets or private user data.

## Idempotence and Recovery

Local tests use disposable in-memory PostgreSQL or browser session data. The initial Supabase migration created new objects on a verified empty project; no previous user data needed migration or a backup. The opt-in hosted smoke test created explicitly disposable identities and removed only their marked records after checking ownership. No production restore, reset or cleanup of existing user data was performed. Imports into nonempty portfolios remain blocked until a separately verified backup workflow exists, as permitted by the specification. Keep previous deployment versions for rollback; never reset a database or delete volumes to resolve a deployment error.

## Artifacts and Notes

Original requirements: `docs/portfolio-tracker-spec.md`; earlier review: `docs/portfolio-tracker-review.md`. Focused implementation reports accompany independent components.

## Interfaces and Dependencies

Svelte 5/SvelteKit with adapter-static, TypeScript, Supabase JS, Decimal.js, viem for checksum addresses, ECharts, Vitest, Playwright, and PGlite for isolated SQL verification. The server accepts `{action, ...payload}` and derives owner identity from verified JWT. Domain values and JSON amounts use decimal strings; PostgreSQL uses numeric. No generic provider framework or separate state library is introduced.
