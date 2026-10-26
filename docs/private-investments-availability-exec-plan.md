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

## Surprises & Discoveries

Locks already exist independently of asset type. Asset types feed validation and JSON/CSV schemas from one constant, but two PostgreSQL constraints have their own lists. Wallet totals are independent values; wallet details must never be counted again as separate available assets. Their unclassified total is “Unknown availability”, rather than an unsupported claim that it is available.

## Decision Log

- 2026-10-27: Use `private` for unlisted investments; listed Enflame, Hongfucheng and Unitree remain stocks even while locked. Preserve all investment terms and existing automatic quote behavior.
- 2026-10-27: Reuse the existing `AllocationChart`, `groupValuation` and `PositionAvailability`. A shared reactive minute clock keeps the chart, filters, icons and countdown synchronized at unlock boundaries.
- 2026-10-27: Availability allocation uses independent positive asset values; liabilities are excluded and account totals without lock metadata remain unknown. Unknown-date locks stay locked and sort after dated locks.
- 2026-10-27: This task changes local source and an unapplied migration. Production deployment, schema application and reclassification of live YMTC require explicit release authorization; no hosted data is modified during development.
- 2026-10-27: Independent review found a pre-existing imported-lock timestamp loss during ordinary edits. Reproduced with a failing browser test and fixed by preserving the exact timestamp when its UTC date is unchanged. Existing allocation tests now select the named chart instead of its page index; the stock expiry test installs its fake clock before page initialization so the shared timer is controlled.
- 2026-10-27: The user authorized production deployment, the schema migration and YMTC reclassification, with all financial terms and other stock bindings preserved. Release preflight caught that version `20261027000000` was already assigned to hourly FX refresh. The private-investment migration is now `20261027010000_private_investments.sql`; the database test loader rejects duplicate migration versions, reproducing the hosted runner's uniqueness requirement. No production mutation occurred during the failed preflight.

## Outcomes & Retrospective

The feature is implemented and independently reviewed. The one preservation finding is fixed with a RED→GREEN browser test. The first complete browser run passed 220/250; the 30 failures were six old test assumptions repeated across five projects (chart indices, the expanded type list and an anchored date selector/fake-clock setup). After those repairs and final simplification, all 255 browser tests and all 339 unit/integration/database tests pass. There are no remaining actionable review findings. No production changes have been made; the new database migration remains unapplied to hosted environments.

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

No production actions are part of this development run. The migration changes constraints only, without rewriting/deleting portfolio rows. Its reverse would require proving no private rows remain, so do not run a destructive downgrade. Browser tests use disposable sessionStorage fixtures and database tests use in-memory databases. Keep changes isolated from existing ignored production records and credentials.

## Artifacts and Notes

Baseline: `npm test` — 19 files, 333 tests passed. The original checkout had no uncommitted changes and was two commits ahead of origin/main. The created but unwritable native worktree remains attached; its tracked contents can be synchronized to the finished local commit without copying private files.

Final evidence: `/private/tmp/private-investments-final-e2e.log` (255 passed), `/private/tmp/private-investments-design-detect.json` (empty findings), and `/private/tmp/portfolio-availability-{desktop,mobile}.png` with focused `chart`/`locks` captures. Private production records and credentials are untouched and excluded from Git.

## Interfaces and Dependencies

Use existing Decimal arithmetic, Svelte reactivity, native SVG, AllocationChart and position editing APIs. No new package is required. Extend `groupValuation` with an availability grouping and retain historical import compatibility with optional derived availability metadata. All date boundaries remain UTC, while displayed dates use the user's existing timezone settings.
