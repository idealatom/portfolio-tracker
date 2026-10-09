# Refine portfolio controls and time display

This living ExecPlan follows `/Users/idealatom/.codex/PLANS.md`.

## Purpose / Big Picture

Make token addresses link to their own network explorer and offer adjacent copy buttons. Add protocol grouping, searchable network/protocol multiselects with icons and reset controls, aligned group values, overview allocation doughnuts, themed currency choices with flags, timezone offsets/browser detection and saved 12/24-hour preferences. Updated cells show relative time with an exact-date tooltip. Commit and deploy only this work; keep unrelated Wio work unpublished.

## Progress

- [x] Follow-up: implemented numeric Amount/USD Price/Updated sorting, multiple type/account/status filters, remembered dust preference, collapsed groups, chart tooltips and tiny-slice rendering regression.
- [x] Follow-up: review, repair and simplification complete; isolated release passes 209 tests, 140 browser scenarios, type checking and production build.
- [x] Follow-up: committed as 6355a56, deployed the frontend and verified production at 2026-10-09 20:39 UTC.
- [x] 2026-10-09: Investigated existing selectors, chain catalog, address details, allocation and settings persistence.
- [x] 2026-10-09: Implemented shared controls and presentation changes.
- [x] 2026-10-09: Added regressions, completed review/fixes and simplification; isolated release passes 202 tests and 110 browser scenarios.
- [x] 2026-10-09: Committed the tested isolated release as fe3b8b3, deployed the SQL routine, backend and frontend, and verified production.

## Surprises & Discoveries

Follow-up (2026-10-09): production now includes fd3069f (DeBank sync feedback), which is the release baseline for the next UI changes. Wio remains uncommitted and excluded. A browser raster reproduction with values 150787 / 10960.93 / 4 / 0.01 renders 695 solid purple pixels for the last 0.00000618% slice: normalized dashed SVG circles lose accuracy at tiny dash lengths. Replace them with filled annular paths, keeping exact proportions rather than inflating small slices. The existing valuation contains unit price, quote-unit factor and FX rate; these are the source for USD Price, with total/quantity as the fallback for imported total-only positions.

The chain catalog already assigns an explorer to every supported network. Detail popups already offer a separate explorer action and copying, but list addresses do not. Currency uses native datalist styling. Settings persist as JSON, but commit_portfolio rebuilt that JSON using only timezone and observationStartedAt. A code-only SQL migration must replace this routine to retain timeFormat; it neither alters tables nor rewrites existing rows. Wio modifies Settings, types and transfer in the shared checkout. A concurrent task added refresh-status changes; these must also be excluded from this release.

## Decision Log

- 2026-10-09: Follow-up extends the existing asset screen; use browser storage for the display-only hide-small preference (default on), keep group order by total Value and sort positions inside groups by the selected column. Keep contract actions in token details/forms. Reuse Bits UI tooltips and current SVG/legend markup; no new dependency or backend migration is needed.
- 2026-10-09: Extend the existing Bits UI combobox for multiple selection and resets; reuse EntityIcon and currency flag rendering. Keep required form choices valid; reset optional/filter choices to their neutral option.
- 2026-10-09: Default existing portfolios to 24-hour display and preserve optional timeFormat through mutation/export/import. Use current browser offset rules, including DST, in timezone options.
- 2026-10-09: Reuse one allocation component for both cards. Draw positive-value segments; retain negative and missing amounts in the legend with a clear explanation, avoiding misleading pie slices.
- 2026-10-09: Replace only commit_portfolio using the repository's existing CREATE OR REPLACE migration convention. Validate timeFormat and merge the two editable preferences with stored settings. Preserve ownership checks, grants and observationStartedAt. Production routine metadata was read: database postgres, Supabase project jbiscjsislapgbunqlfs, original body matches the versioned baseline, SECURITY DEFINER, search_path public/pg_temp, execute restricted to postgres/service_role.

## Outcomes & Retrospective

Follow-up verification (2026-10-09): the new Amount/Price/Updated sorts pass in both directions; USD price accounts for FX, quote-unit factors, imported totals and prices below one cent. Type/account/status selections combine correctly; collapsed groups retain sums; the default-on dust preference survives navigation and reload in either state. The tiny-deposit raster test no longer paints an inflated purple slice. Keyboard and pointer tooltips pass across all five browser configurations. Review fixed unavailable percentage labels and tooltip accessibility; closed tooltips are hidden during their exit transition. Closing-position tests explicitly disable the now-default dust filter to reveal zero balances. Final simplification removed the unused compact contract-address API/styles and shared desktop/mobile sort definitions and percentage text. Desktop/mobile screenshots confirm aligned group totals. Fresh checks in `/private/tmp/portfolio-assets.Ay7BNy`: 209 tests, 140 browser scenarios, zero Svelte errors/warnings, production build successful (existing chunk-size advisory only). No backend or database change is required for this follow-up.

Implementation complete. Review fixed missing explorer/copy controls on private token forms and stale copy confirmation after editing an address. Visual review confirmed group Value alignment and themed currency choices. During search the old selected icon is now hidden, avoiding a USD flag beside an EUR query. SQL persistence regression failed against the old routine and passes with the change, including an older timezone-only save and invalid-format rollback. Follow-up SQL review found no issues. The isolated release passes 202 tests, 110 browser scenarios across five desktop/mobile configurations, type checking (zero errors/warnings), Deno checking and production build. Final simplification removed obsolete network-panel styles, reused flags/address/precision components and replaced network-specific UI branching with explicit catalog URL prefixes. Concurrent refresh changes in Accounts, client and asset-list tests were excluded from the release without altering that work in the shared checkout.

Explorer verification found deprecated FTMScan (https://docs.ftmscan.com/) and an active replacement at https://explorer.fantom.network/ with `/assets/:address` routes. Cronos token pages use https://explorer.cronos.com/token/ (verified through its token tracker). The catalog now stores explicit token-explorer URL prefixes per network, so different route shapes require no UI branching.

Production verification: Cloudflare canonical deployment adc6c479-aa2e-4628-97ce-0885086775d4 completed at 2026-10-09 19:57:11 UTC with commit fe3b8b3840a56e091dd3d5913d983a5b353d725e. The main URL returns HTTP 200 and its HTML SHA-256 matches the tested build exactly (6cf916a4c4d5e7fac484547129d5a7c9c9a65597f3cff79828e0526222c5dbc3). Supabase portfolio-api version 12 is ACTIVE; anonymous requests return 401. SQL migration 20261009195000 replaced only commit_portfolio code and registered its version in the same transaction; the installed body and unchanged privileges were verified. No existing user rows were rewritten. Desktop Chromium and iPhone WebKit loaded all six public routes with a working sign-in button, no JavaScript errors or horizontal overflow, and the expected icon CSP. Authenticated feature flows were verified in the isolated local test suite, not against user production data.

## Context and Orientation

SearchSelect owns the common combobox. Assets owns filters, grouping and desktop/mobile rows. AssetDetails and AssetForm display contracts. Catalog defines chains/explorers and currency flags. Workspace owns overview cards. Settings, client portfolio, shared operations and domain transfer/types own saved preferences. display.ts formats dates; HistoryChart, Accounts and asset views use it.

## Plan of Work

Extend the shared combobox with optional multiple selection, reset values and network/currency icons. Replace inline filters and native currency datalist. Reuse a contract-address component at display sites. Split group name/value cells. Add relative-time rendering and persist/display time preferences across the project. Replace duplicate overview allocation lists with a shared chart/list component. Test new behavior and existing critical flows, review the complete diff and simplify. Build a release from committed baseline plus this task's changes, excluding Wio hunks.

## Concrete Steps

In `/Users/idealatom/projects/portfolio-tracker`: run targeted Vitest and Playwright regressions, `npm run check`, `npm test`, `npx playwright test --workers=4`, `deno check --config supabase/functions/deno.json supabase/functions/portfolio-api/index.ts`, production build and `git diff --check`. Repeat full checks in `/private/tmp/portfolio-controls.NfO1Bi` without Wio or concurrent refresh changes. An isolated Playwright config uses port 4317 because 4173 is occupied by another task. Deploy the single SQL routine and backend to existing Supabase project `jbiscjsislapgbunqlfs`, then Cloudflare Pages `portfolio-tracker` branch main.

## Validation and Acceptance

Test combined network/protocol choices, keyboard search and clearing, protocol groups and aligned sums, correct network explorer/copy, currency selection and flags, DST-aware timezone labels/browser zone, 12/24 persistence and exact tooltips, relative-time updates, positive/negative/zero/missing chart data. Inspect desktop/mobile screenshots. Verify production canonical commit/build and public routes without changing user data.

## Idempotence and Recovery

The SQL migration only replaces the code of commit_portfolio; it executes no DML and changes no table structure. Retain the versioned original routine and previous deployments for rollback. No manual refresh or destructive data operation is required. Preserve Wio and concurrent refresh files/hunks. Use disposable test fixtures only. Stage source bytes from the tested isolated release, verifying each staged file before committing. Deploy only the explicit SQL migration, not an unreviewed batch of pending migrations, and verify the installed body and privileges afterward.

Before applying the routine, its original code was saved at `/Users/idealatom/projects/portfolio-tracker/.env.rollback-commit-portfolio-20261009T1953.sql` (ignored, mode 0600). This is a code rollback copy, not a database backup. The original body matched the versioned baseline, and a transaction guard prevented overwriting an unexpectedly changed routine. Prior frontend deployment 991d2bca-dcd6-4694-9f28-b831b90ac44f and backend version 11 remain the previous release references.

## Artifacts and Notes

Follow-up release baseline is `fd3069f`, verified as the canonical production commit before work. Release directory is `/private/tmp/portfolio-assets.Ay7BNy`; its Playwright port is 4327. Only Assets, AllocationChart, ContractAddress, app.css, two existing browser-test files and this plan belong to the follow-up. Wio remains excluded. Deployed commit: `6355a56067679749a470e898b465668af414162b`; Cloudflare deployment `36262f8b-e37c-4e55-8f03-3844dba0d59e` succeeded at 2026-10-09 20:39:16 UTC. The canonical site returns the exact production HTML from the tested release (SHA-256 `76b52faf4e5de9698d558c5db4563e93cda7856c1f931c5ca902ad35ee309b5e`). Desktop Chromium and iPhone WebKit passed all six public routes: HTTP 200, sign-in ready, no page errors or horizontal overflow. Authenticated feature flows were exercised locally with disposable fixtures. This follow-up changed no backend or persistent portfolio data.

Baseline is `3427bbe`; deployed application code is `fe3b8b3`. Production is https://portfolio-tracker-2mw.pages.dev. Release snapshot: `/private/tmp/portfolio-controls.NfO1Bi`; deployment: https://adc6c479.portfolio-tracker-2mw.pages.dev. Wio and concurrent refresh-status changes remain unpublished by this task.

## Interfaces and Dependencies

Reuse Bits UI, Decimal, browser Intl/clipboard, flag-icons and existing chain metadata. Extend PortfolioSettings only with optional timeFormat. No new dependency or table schema change; one database routine receives the preference-preservation fix.
