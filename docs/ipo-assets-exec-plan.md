# General position terms and availability

This ExecPlan follows `/Users/idealatom/.codex/PLANS.md`. The 2026-10-27 simplification supersedes the initial unshipped IPO-specific model.

## Purpose / Big Picture

Track IPO/pre-IPO and ordinary listed shares through the same Stocks flow. A position can optionally record its entry price, exit commissions and lock status. Before a quote exists, market positions use the recorded entry price. Linking a listed ticker enables the existing shared quote refresh without changing the cost basis or creating another asset type.

## Progress

- [x] Investigated existing stock identity, valuation, validation, transfers and persistence; preserved pre-existing Wio edits.
- [x] Removed the separate IPO asset type, nested IPO object, category and type-based calculation/UI branches.
- [x] Added common optional `entryPrice`, `feePercent`, `profitFeePercent`, and availability fields; retained manual-price, manual-total and FX valuation behavior.
- [x] Covered listed/unlisted shares, optional fees, other assets, manual totals, FX, stale prices, zero/closed positions, JSON/CSV and database validation.
- [x] Reviewed the complete feature diff independently and locally; fixed currency preservation, import snapshot pricing, expired unlock-date preservation and null quantity constraints.
- [x] Simplified the form to one shared asset-name input and one common investment-terms section; no new dependency or pricing provider.
- [x] Ran 340 unit/integration/database tests, type checking and a full 210-scenario browser suite successfully.
- [x] Finished the focused browser rerun after final markup deduplication: 50/50 across all five browser projects; inspected desktop/mobile captures.

## Surprises & Discoveries

IPO had no distinct pricing identity: it already referenced equity/fund instruments. Separate type branches only restricted reusable fields. The existing manual current price cannot replace entry price because commissions need an unchanged cost basis after a market-price update.

`get_portfolio` only returns market quotes for already-held instruments. Creating or importing a first position needs canonical quotes before calculating its initial snapshot. The service-only quote RPC now accepts one deduplicated instrument-ID batch for both save and CSV import. Imported JSON instrument IDs are intentionally remapped and imported quotes discarded; that existing private-restore policy remains unchanged.

PostgreSQL's existing `valid_decimal` accepts null for optional fields, so entry terms require an explicit non-null quantity check. A dated position becoming available must retain its recorded date during unrelated edits.

## Decision Log

- 2026-10-27: IPO/pre-IPO is an ordinary equity, not a distinct asset category. General terms belong to the position, so multiple deals sharing a quote keep separate costs and commissions.
- The general commission is a percentage of invested capital, withheld at exit. Performance commission is a percentage of positive gross gain before the general commission. The user explicitly confirmed both bases and whole-position locks.
- Optional scalar fields are sufficient; no new terms class, stage enum, configuration system or compatibility adapter for the unshipped prototype.
- Entry price and commissions apply to manually recorded assets with a quantity. Existing crypto identity requirements and DeBank read-only behavior remain. Manual total valuations can retain a quantity for cost-basis calculations.
- A missing/stale entry-currency FX rate must not invalidate a known market USD value when no commissions depend on it. Commission amounts remain Decimal calculations.
- Availability uses the existing unlock date plus an optional boolean for unknown-date locks. Dates unlock at midnight UTC without modifying stored records. Locked assets remain in net worth.
- Initial implementation stayed local on `codex/ipo-assets`. On 2026-10-27 the user explicitly authorized committing this work and deploying it to production; the release is isolated on `codex/position-terms-release`.

## Outcomes & Retrospective

The domain no longer contains IPO-specific types or fields. Ordinary Stocks support prelisting entry-price valuation, optional exit commissions and common availability. JSON/CSV preserve the terms. Shared stock-price refresh remains unchanged.

340 tests pass; svelte-check reports zero errors/warnings. The full browser suite passed 210/210 across desktop Chromium, mobile Chromium, Firefox, WebKit and iPhone. Production build succeeded through Playwright's build step (existing large-bundle advisory). Independent review found no remaining actionable issue after fixes. After final markup deduplication, the 50 form scenarios passed again across all five browser projects, and desktop/mobile screenshots were inspected.

## Context and Orientation

`src/lib/domain/types.ts` defines Position. `valuation.ts` is shared by UI, API and snapshots. `validation.ts` validates writes; `transfer.ts` cleans JSON and imports/exports CSV. `AssetForm.svelte` and `AssetDetails.svelte` edit/display common terms. `PositionAvailability.svelte` renders lock status. `server/api.ts` hydrates canonical market quotes before save/import snapshots. The pending migration is `supabase/migrations/20261025000000_position_terms.sql`.

## Plan of Work

Adapt the original feature tests to ordinary equities and flat optional terms, observe the old model fail, then remove special IPO branches. Extend the common form and detail calculation. Keep the existing SQL asset-type constraint and add only optional-term constraints and the canonical-quote RPC. Review the whole feature, reproduce defects before fixes, simplify and verify again.

## Concrete Steps

Run from `/Users/idealatom/projects/portfolio-tracker`:

    npm test
    npm run check
    npm run test:e2e -- --timeout=60000
    npm run test:e2e -- tests/e2e/stocks.spec.ts --timeout=60000
    git diff --check

Tests use isolated in-memory PGlite databases and disposable demo browser storage. Browser tests require binding localhost port 4173; the sandbox initially blocked binding and the approved escalated test command succeeded.

## Validation and Acceptance

100 shares at entry $10, market $15, general fee 5% and profit fee 20% produce invested $1,000, gross $1,500, fees $50/$100, net $1,350. At $8 net is $750. Before listing net is $950. Blank commissions deduct nothing. A second deal sharing a ticker retains its own fees. Closed/empty positions have no commissions. Manual current-price and total-value inputs remain authoritative. Missing market quotes use entry price only when provided; stale known quotes are retained.

A dated lock expires automatically and its original date survives later edits. Unknown-date locks persist until cleared. Linking either stock or non-stock instruments preserves recorded cost currency. The first snapshot of a listed CSV import uses canonical quotes, not entry fallback. Optional terms survive JSON/CSV; old exports without them remain valid.

## Idempotence and Recovery

Only source files and isolated test stores are changed. The earlier IPO migration was untracked and never applied in this task; its replacement retains the existing asset-type constraint and does not rewrite or delete data. Deployment/migration of any persistent environment requires separate authorization. Source-only comparison snapshots are `/tmp/portfolio-ipo-baseline.json` and `/tmp/portfolio-general-terms-baseline.json`; these are review aids, not database backups. Pre-existing Wio files and changes are preserved.

## Artifacts and Notes

Logs: `/tmp/general-terms-final-tests.log`, `/tmp/general-terms-final-check.log`, `/tmp/general-terms-final-e2e.log`, `/tmp/general-terms-final-stocks.log`. Red/green evidence was obtained for common terms, cost-only missing FX, expired lock dates, generic instrument currency changes, null database quantity and initial CSV snapshot pricing. Mechanical UI detector reported no findings.

## Interfaces and Dependencies

Position gains optional decimal-string `entryPrice`, `feePercent`, `profitFeePercent` and optional boolean `locked`; `unlockAt` already existed. Entry cost uses Position.currency. `evaluatePosition` returns a derived `investment` breakdown for details, excluded from snapshot item serialization. Existing Decimal arithmetic, stock instrument identity, quote refresh, SearchSelect and styles are reused. The canonical-quote RPC is service-only and never trusts prices from imports or browser input.

## 2026-10-27: ROI in the asset list

Completed the requested visual position ROI: the existing investment calculation now derives `roiPercent = net profit / invested capital * 100`. One shared snippet shows signed, colored ROI under position value in desktop/mobile lists; absent entry prices and closed positions omit it, unavailable inputs show a dash. The metric uses entry currency after exit commissions, excluding payouts and realized gains. Native-currency ROI remains calculable when only the USD exchange rate is missing. No persisted field, schema or new component was added.

Verification: 346 unit/integration/database tests and zero type-check errors/warnings; 145 relevant browser scenarios passed before final review, then all 55 stock/form/ROI scenarios passed across five browser projects after the final fix. Builds succeeded, desktop/mobile captures were inspected, and the UI detector reported no findings. Review found an unnecessary portfolio-inclusion guard hiding ROI for archived accounts; a failing browser test reproduced it and the guard was removed. Final simplification removed a style already inherited from the global typography. Concurrent external filter/empty-state/HistoryChart changes were preserved. ROI comparison snapshot is `/tmp/portfolio-roi-baseline.json`; final logs are `/tmp/roi-final-tests.log`, `/tmp/roi-final-check.log`, `/tmp/roi-final-browser.log`. No deployment or persistent data mutation.

## 2026-10-27: Authorized production release

Release source was reconstructed from baseline `3f56e2b` in an isolated managed worktree, excluding unrelated Wio imports and concurrent filter/empty-state changes. The original CSV parser remains in place. Exact release validation passed 330 unit/integration/database tests, all 210 browser scenarios across five projects, Svelte check with zero errors/warnings, and Deno entry checking. Production build uses `PUBLIC_DEMO_MODE=false`.

Read-only production preflight confirmed Supabase project `jbiscjsislapgbunqlfs`, portfolio-api v14 ACTIVE, six existing migrations, no canonical quote RPC and no positions using the new fields. Cloudflare production currently uses deployment `75c5ee2d-5ad7-48e4-be6d-5eb55b76d384` from `46ecbeb`; its runtime source equals the release baseline. The new migration only adds constraints and a service-only read RPC: it does not update, delete or transform portfolio records. Deploy the additive migration before the API and UI. Previous versioned source and Pages deployment remain available for application rollback; leave additive schema in place when rolling back the application.

Final release review reproduced one additional edge case: a failed ticker replacement could remove the old binding when an entry price allowed saving. The form now retains the old identity until a successful replacement; explicit clearing still removes it. The browser regression failed before the fix, then all 55 stock/form/ROI scenarios passed across five projects. The final 330 unit/integration/database tests and zero-error type check passed again. Independent re-review and the simplification pass found no remaining actionable issues. Fresh and aged entry-fallback estimates were also verified without changing their existing behavior.
