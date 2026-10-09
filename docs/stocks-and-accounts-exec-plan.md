# Simplify stocks and account management

This living ExecPlan follows `/Users/idealatom/.codex/PLANS.md`.

## Purpose / Big Picture

Replace account cards with a compact list (name, type, value, updated, actions), with secondary source details behind expansion. Remove the duplicate Add wallet action. Show account icons inside allocation tooltips. Remove asset-list Updated and repeated symbol/name subtitles. Present equities and funds as one Stocks category. Adding a stock should require an account, a searchable company/ticker/listing, quantity and currency; verified provider metadata and price load automatically. Explain instruments and identity to the user after implementation.

## Progress

- [x] Investigated forms, valuation, source adapters and SQL persistence. Verified public Yahoo search/chart responses for AAPL and VOD.L.
- [x] Implement source/API/refresh, simplified stock form and consolidated Stocks presentation.
- [x] Implement compact account list and remaining asset/chart refinements.
- [x] Review, repair, simplify and test an isolated release without Wio.
- [x] Commit, deploy authorized changes and verify production.

## Surprises & Discoveries

The project currently refreshes FX and DeBank only; stock metadata in the instrument selector does not imply an automatic quote source. Existing service-only store_quotes accepts canonical instruments and quotes and preserves newer observations. No schema migration is needed. Equity/fund are persistent schema types; combine them for display and historical category aggregation without changing stored positions or snapshots. Unrelated Wio changes in Settings/types/transfer/README and new Wio files remain unpublished.

## Decision Log

- 2026-10-10: Reuse authenticated portfolio-api for stock search/quote requests, fixed provider URLs, bounded input/response, timeouts and validation. Use existing store_quotes rather than a new table or migration. Never accept client-provided prices as provider quotes.
- 2026-10-10: Normalize minor-unit listings (GBp, ZAc, ILA) to their major currency before exposing a quote. Preserve actual source timestamps and report unavailable sources rather than inventing prices.
- 2026-10-10: Retain detailed account sync diagnostics in expansion, with key error/partial status visible. Reuse AccountName, RelativeTime and SearchSelect. Ordinary Stocks flow hides direction, exchange and quote-unit-factor fields; preserve advanced editing of existing manual positions.
- 2026-10-10: Dispatch independent account-list and provider-adapter work with disjoint file ownership; parent integrates API, refresh, form and shared category behavior.

## Outcomes & Retrospective

Implementation complete. Final isolated release passed 302 unit/integration tests, typecheck, Deno check and 180 browser scenarios across Chromium desktop/mobile, Firefox and Safari desktop/iPhone. Desktop/mobile screenshots were inspected. Independent review found and repaired out-of-order client quote replacement, hidden liability direction, private imported metadata entering the shared instrument catalog, and failed stock quotes starving wallet refresh. Regression tests cover each case. A second review found no remaining issues. Simplification removed obsolete account-card CSS and wallet-only form state and reused the currency/direction controls. No production data changed during investigation.

## Context and Orientation

AssetForm owns position entry. SearchSelect wraps Bits UI. Portfolio client sends authenticated actions to server/api; refresh orchestrates sources. Domain valuation converts prices and FX and builds snapshots. Instruments describe assets; positions describe holdings in an account. Existing shared instruments/quotes are service-written, while privateInstrument is position-owned manual identity. AccountName already renders optional account favicons.

## Plan of Work

Implement and test a bounded Yahoo adapter, then expose authenticated search/quote actions and refresh stock observations. Extend SearchSelect to notify query changes and accept remotely filtered choices. Simplify new Stocks entry, automatically bind canonical metadata and quote, and handle failures/stale asynchronous responses. Combine equities/funds in filters, grouping, allocation and historical selection. Remove duplicate list text and timestamps, reuse account rendering in tooltips. Integrate the independently revised account list.

## Concrete Steps

Work in `/Users/idealatom/projects/portfolio-tracker`. Run adapter/API/valuation regressions and browser scenarios for selecting/saving/editing stocks, alternate currency, failed/out-of-order search/quotes, preserved history, account actions and tooltips. Run `npm run check`, `npm test`, Deno check, the full Playwright suite and production build in a git-archive release from baseline `1b8f42f` plus only this task's changes. Use a dedicated local port. Stage exact tested source bytes, commit, deploy portfolio-api if changed and Cloudflare Pages portfolio-tracker.

## Validation and Acceptance

Ticker results show ticker, company and exchange; choosing one loads a real quote and hides technical identity fields. Persisted holdings reload with correct valuation, including minor-unit listings, ETFs and currency conversion. Existing manual holdings remain editable. Stocks allocation/history combines both persistent types exactly once. Account sync/archive/restore/edit actions and error visibility survive the list redesign. Updated remains available for accounts and asset details, not in the asset list.

## Idempotence and Recovery

No destructive migration or portfolio replacement is authorized or required. Source queries disclose only searched public ticker text. Keep prior deployment references and versioned code for rollback. Deploy from isolated source to exclude Wio. Tests use disposable fixtures; production verification is read-only and must not create holdings or refresh user wallets.

## Artifacts and Notes

Baseline `1b8f42f`; production https://portfolio-tracker-2mw.pages.dev. Existing source-only Wio files must be preserved.

Release verification on 2026-10-10 (Africa/Cairo): code commit `46ecbeb662f0617cd218d5c2de19ed48ee0c09e1`; isolated source `/private/tmp/portfolio-stocks.97zqlgza`. Cloudflare production deployment `75c5ee2d-5ad7-48e4-be6d-5eb55b76d384` reports source `46ecbeb`. Canonical root returns HTTP 200 with HTML SHA-256 `65f19515c3f641f722de2809cf9aa559b8e70cb7b7f5730b1d9b4a4b6fa1ae37`, matching the production build. Supabase `portfolio-api` is ACTIVE at version 14; anonymous stock-search requests return 401. The production asset route renders the sign-in screen correctly. Authenticated holding entry was covered in local browser fixtures; no test holdings were created in production. No migrations ran. All 11 unrelated Wio paths remain local and outside the release.

## Interfaces and Dependencies

Reuse Bits UI, Decimal, shared instrument/quote schemas, SourceError, readBoundedText, existing persistence RPCs and browser Intl. Add no package dependencies. The public Yahoo Finance source may be unavailable or delayed; errors must preserve previously stored values and remain visible.
