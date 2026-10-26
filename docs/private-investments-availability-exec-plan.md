# Private investments and asset availability

This living ExecPlan follows `/Users/idealatom/.codex/PLANS.md`. The user's request is the specification; execute without design or plan approval gates.

## Purpose / Big Picture

Separate unlisted pre-IPO and venture holdings from listed stocks with a `private` asset type, displayed as “Private investments”. Show the available and locked portions of the portfolio on Overview, list locked holdings in unlock-date order with days remaining, and expose locks and an availability filter in desktop/mobile asset lists.

## Progress

- [x] Investigated the existing valuation, allocation chart, forms, transfer schemas and hosted constraints; clean baseline: 333 tests passed.
- [x] Created branch `codex/private-investments-availability` from `31c7081`. The native worktree is not writable under this sandbox, so implementation uses the original project directory.
- [x] Add failing domain/database/browser coverage; confirmed five domain/database failures and a missing-chart browser failure before implementation.
- [x] Implement the private asset type and compatible, non-destructive migration; full unit/integration/database suite passes 339 tests.
- [x] Reuse valuation grouping and the allocation chart for availability; implement lock list, countdown and filters. Four new browser scenarios passed in all five projects during the first full run.
- [x] Run checks, tests, build and browser coverage; inspected desktop/mobile renders. Final: 339/339 unit/integration/database tests, 255/255 browser tests across five projects, type check with zero errors/warnings; build succeeds. Impeccable detector returned no findings.
- [x] Review the complete diff, fix findings, simplify and rerun checks. Independent review's one timestamp-preservation finding is fixed and covered by a failing-then-passing browser test. Final simplification removed obsolete test casts and reused semantic chart selectors.
- [x] Back up affected production data and release artifacts outside the cloud hosts; verify native application-data recovery in a disposable database before migration.
- [x] Apply `20261027010000`, publish API version 17 and Pages deployment `561dee8f-613d-4804-b3a9-590558a36b45`, then reclassify YMTC through the native versioned commit. All protected terms and all other positions compare unchanged.
- [x] Confirm the post-release scheduled quote refresh succeeded for Enflame, Hongfucheng and Unitree at 20:55 UTC on 2026-10-26.
- [x] Reproduce and repair a catalog-constraint migration finding with a failing-then-passing database test; 340 tests and type checking pass. Verify the forward correction on a fresh restored production copy.
- [x] Apply the catalog-constraint correction and complete final production comparison. At 2026-10-26T21:00:18.991Z, both migration entries, exact protected fields, all other positions, prior history, unchanged routines/ACLs and active scheduler were verified. API remains active at version 17; public production HTML matches the released build.

## Surprises & Discoveries

Locks already exist independently of asset type. Asset types feed validation and JSON/CSV schemas from one constant, but two PostgreSQL constraints have their own lists. Wallet totals are independent values; wallet details must never be counted again as separate available assets. Their unclassified total is “Unknown availability”, rather than an unsupported claim that it is available.

## Decision Log

- 2026-10-27: Use `private` for unlisted investments; listed Enflame, Hongfucheng and Unitree remain stocks even while locked. Preserve all investment terms and existing automatic quote behavior.
- 2026-10-27: Reuse the existing `AllocationChart`, `groupValuation` and `PositionAvailability`. A shared reactive minute clock keeps the chart, filters, icons and countdown synchronized at unlock boundaries.
- 2026-10-27: Availability allocation uses independent positive asset values; liabilities are excluded and account totals without lock metadata remain unknown. Unknown-date locks stay locked and sort after dated locks.
- 2026-10-27: This task changes local source and an unapplied migration. Production deployment, schema application and reclassification of live YMTC require explicit release authorization; no hosted data is modified during development.
- 2026-10-27: Independent review found a pre-existing imported-lock timestamp loss during ordinary edits. Reproduced with a failing browser test and fixed by preserving the exact timestamp when its UTC date is unchanged. Existing allocation tests now select the named chart instead of its page index; the stock expiry test installs its fake clock before page initialization so the shared timer is controlled.
- 2026-10-27: The user authorized production deployment, the schema migration and YMTC reclassification, with all financial terms and other stock bindings preserved. Release preflight caught that version `20261027000000` was already assigned to hourly FX refresh. The private-investment migration is now `20261027010000_private_investments.sql`; the database test loader rejects duplicate migration versions, reproducing the hosted runner's uniqueness requirement. No production mutation occurred during the failed preflight.
- 2026-10-27: Postflight constraint-definition comparison found that `20261027010000` removed the shared instrument privacy check instead of the old instrument type check. Private positions worked, but shared private instruments were still rejected. Forward migration `20261027011000_private_instrument_constraints.sql` removes the remaining obsolete type check and restores the privacy check under an explicit name. Do not rewrite an applied migration. A regression test covers both private instrument storage and rejection of owner IDs/notes in the shared catalog.

## Outcomes & Retrospective

The feature is deployed to `https://portfolio-tracker-2mw.pages.dev` against Supabase project `jbiscjsislapgbunqlfs`. Runtime source is commit `948f52a1316d5d3ec32279dfc277edf603b2a2ef`; the catalog-constraint correction from `0f85ae9` was applied as a subsequent database-only release at 2026-10-26T20:59:39.882Z. YMTC is a private holding of USD 35,000, locked until an unknown date after listing. Its terms, every other position, accounts and historical snapshots were compared after the conversion. All 255 browser tests passed for the deployed runtime; the subsequent database regression increases the unit/integration/database total to 340 passing tests. Type checking reports zero errors/warnings. The imported-lock timestamp, migration-version collision and catalog-constraint findings are fixed. No actionable findings remain.

## Context and Orientation

The project is a Svelte 5/SvelteKit app. `src/lib/domain/types.ts` defines `ASSET_TYPES` and valuation records; `valuation.ts` computes independent balances and allocations. `transfer.ts` derives its asset-type schemas from that constant. `src/lib/components/Workspace.svelte` contains Overview, `Assets.svelte` handles filters and both asset list layouts, and `AssetForm.svelte` edits investment and availability terms. `PositionAvailability.svelte` already renders lock text. Database migrations are tested in isolated in-memory PGlite databases through `tests/database/harness.ts`.

## Plan of Work

First extend meaningful tests in the existing position-terms, valuation and database suites, plus a focused browser suite. Add the asset type, manual-valuation validation and a forward migration that widens only the asset-type constraints. Keep unlisted amounts editable without a ticker, share count or fabricated entry price.

Then add derived availability to live valuation items and reuse `groupValuation` for the independent asset split. Keep the field optional in exported historical items for old backup compatibility. Add a shared clock, replace the per-row lock timers, and render an SVG padlock through the existing availability component. Extend the form and filters, and add a locked-holdings component next to the reused donut chart on Overview. Match existing typography, surfaces and responsive breakpoints.

Finally verify complete behavior, visually inspect the changed UI, review the entire diff and simplify. Do not introduce a parallel pricing, commission, lock or chart implementation.

## Concrete Steps

Work in `/Users/idealatom/projects/portfolio-tracker` on `codex/private-investments-availability`.

1. Add tests, then run `npm test -- tests/domain/position-terms.test.ts tests/domain/valuation.test.ts tests/database/database.test.ts`; confirm new behavior fails for the expected reasons.
2. Implement domain/schema/form behavior; rerun those tests until green. The database test applies every migration only to disposable in-memory databases.
3. Implement Overview, list and shared clock behavior; run `npm run check` and `npm test`.
4. Run `npm run build` and focused Playwright tests covering private holdings, available/locked filters, unknown-date and expired locks, and the unlock boundary without a reload. Run existing stock/list behavior on affected browser projects.
5. Inspect desktop and phone screenshots, run the Impeccable detector once on changed UI files, review and repair, then rerun relevant verification.

## Validation and Acceptance

A private holding can be created with a name and manual total without an exchange/ticker or share quantity, survives reload and JSON/CSV transfer, and is grouped separately from stocks. Common entry prices, fees and locks round-trip unchanged. PostgreSQL accepts the new type while preserving its other constraints and existing rows.

The availability chart counts each independent positive balance once, retains missing-value counts, excludes debt, and labels unclassified account totals honestly. Dated locks become available exactly at their unlock instant; undated locks remain locked. Closed/archived holdings are absent from the lock widget. The widget is sorted by unlock date, displays rounded-up days remaining or an unknown-date label, and opens the existing asset detail view. Availability filters and the private type work together and reset with Clear filters. Existing stock quotes, ROI, totals and transfers continue to work.

## Idempotence and Recovery

Production release is explicitly authorized. The migrations change constraints only, without rewriting/deleting portfolio rows. Their reverse would require proving no private rows remain, so do not run a destructive downgrade. Keep the prior Pages deployment, API bundle, schema/routine/ACL captures and application data in the private release directory. Database DDL runs in an atomic transaction with row-equality assertions, lock timeout and statement timeout. YMTC conversion uses optimistic concurrency and native portfolio commit, preserving concurrent writes.

Private durable release directory: `/Users/idealatom/projects/portfolio-tracker/.env.private-investments-release-2026-10-27`, mode 0700, ignored by Git. Initial capture: 2026-10-26T20:35:55.867Z; additional pre-conversion and pre-correction captures preserve subsequent writes. The pre-correction capture at 20:56:26.293Z restores 4 accounts, 38 positions, 141 snapshots and 695 history items into an isolated in-memory database through native routines. All financial fields, identities and history items compare equal. Recovery creates fresh account/position concurrency versions and snapshot operation keys; the original versions/keys remain in the backup. This verifies affected application-data recovery, not a complete Supabase Auth/infrastructure disaster recovery or scheduled backup service. The correction was rehearsed against that restored copy without changing existing rows.

## Artifacts and Notes

Baseline: `npm test` — 19 files, 333 tests passed. The original checkout had no uncommitted changes and was two commits ahead of origin/main. The created but unwritable native worktree remains attached; its tracked contents can be synchronized to the finished local commit without copying private files.

Final evidence: `/private/tmp/private-investments-final-e2e.log` (255 passed), `/private/tmp/private-investments-design-detect.json` (empty findings), and `/private/tmp/portfolio-availability-{desktop,mobile}.png` with focused `chart`/`locks` captures. The private release directory contains build/test logs, recovery verification, byte-for-byte HTTP build checks for seven routes and thirty public assets, production conversion verification and `postflight.json`. Credentials and backup data are excluded from Git. The independent production browser reaches the real sign-in page; authenticated holdings were verified through native production data reads instead of claiming an authenticated visual check.

## Interfaces and Dependencies

Use existing Decimal arithmetic, Svelte reactivity, native SVG, AllocationChart and position editing APIs. No new package is required. Extend `groupValuation` with an availability grouping and retain historical import compatibility with optional derived availability metadata. All date boundaries remain UTC, while displayed dates use the user's existing timezone settings.
