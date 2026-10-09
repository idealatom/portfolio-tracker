# Show token holdings and simplify asset details

This living ExecPlan follows `/Users/idealatom/.codex/PLANS.md`.

## Purpose / Big Picture

Show the held token, its icon and amount in Assets; keep account, network and protocol in Location. Remove Price / method, duplicate inclusion captions and the separate sort button. Show a single Updated timestamp with meaningful stale/missing warnings. Sort groups by their visible signed USD sum and display that sum. Show ERC-20 contracts in details. Allow an account website to provide its favicon anywhere its name is shown. Commit and deploy only this work, excluding Wio.

## Progress

- [x] 2026-10-09: Investigated the screenshot and original DeBank HTML captures.
- [x] 2026-10-09: Added regressions and extracted reconciled protocol token rows, amount, identity and separate token/protocol logos.
- [x] 2026-10-09: Simplified Assets and added aggregate group values, contract details and account favicons.
- [x] 2026-10-09: Reviewed, repaired, simplified and verified the full change and isolated release.
- [x] 2026-10-09: Committed `fc553ca`, deployed only this task, and verified production.

## Surprises & Discoveries

The parser currently reads wallet rows plus protocol header totals, ignoring protocol `table_contentRow__` rows. Captures contain WBTC / Ethereum, vkHYPE / HyperEVM and FT / Ethereum with contracts, logos and quantities. Protocol prefixes identify HyperEVM, but unprefixed Ethereum protocol IDs do not identify the network. Contracts are already displayed in AssetDetails when an instrument exists; fixing ingestion supplies the missing identity. Wio work remains uncommitted in the shared checkout. A native worktree was created but the sandbox prevented editing there; it was archived unused.

## Decision Log

- 2026-10-09: Use token links as authoritative chain/contract identity. Only replace a protocol aggregate when supported detailed rows reconcile with its total; never guess a token from a protocol name or allocate a multi-token row arbitrarily.
- 2026-10-09: Keep signed group sums based on visible rows, preserve unknown-value indication, and follow the Value column sort direction. Keep a compact mobile Value header so mobile users retain sorting.
- 2026-10-09: Reuse the image fallback component for account favicons. Send only the website hostname to a fixed favicon origin; do not fetch arbitrary URLs on the backend. Preserve optional account metadata through existing JSON persistence and export without a migration.

## Outcomes & Retrospective

Implementation complete. Review fixed group precision (unknown source precision must not imply cents) and a missing account favicon in the attention panel. Final simplification reuses the existing aggregate precision calculation. Follow-up review found no issues. Shared-checkout type checking reports zero errors/warnings and all 214 unit/integration/database tests pass. The isolated Wio-free release passes 198 unit/integration/database tests, 90 browser tests across five desktop/mobile browser configurations, type checking, Deno entry checking and production build. Desktop/mobile screenshots were visually inspected. Only the existing large-chunk build warning remains. No live portfolio mutations have been performed.

Production verification: Supabase `portfolio-api` v11 is ACTIVE and rejects an anonymous POST with 401. Cloudflare canonical deployment `991d2bca-dcd6-4694-9f28-b831b90ac44f` succeeded at 2026-10-09 19:21:35 UTC and points to `fc553ca60da1f19b3a1e4c64b9b6956292020262`. The HTML at https://portfolio-tracker-2mw.pages.dev matches the tested release byte-for-byte. Chromium desktop and WebKit iPhone checks cover six public routes: all HTTP 200, login available, no page errors or horizontal overflow. The effective HTML CSP permits the fixed favicon origin. Wio files and shared-file hunks remain uncommitted and unpublished. Existing positions gain token metadata on their next normal successful DeBank sync.

## Context and Orientation

`src/lib/server/sources.ts` parses DeBank into source positions; `refresh.ts` persists them and maintains observations. `Assets.svelte` handles desktop/mobile filters and sorting. `AssetDetails.svelte` shows ERC-20 identity. `AccountForm.svelte`, `Accounts.svelte` and `Workspace.svelte` render accounts. Domain types/validation/transfer and shared operations enforce persistence contracts. `EntityIcon.svelte` and `icon-origins.ts` own trusted image fallbacks and the CSP image allowlist.

## Plan of Work

Add reduced synthetic fixtures using observed DeBank markup and verify the existing parser fails to return token data. Parse supported protocol rows with explicit USD values, exact token links and displayed amounts, retaining aggregate fallback for ambiguous/incomplete data. Preserve separate protocol logos. Update group derivation and compact rendering. Add optional account website metadata, validation, favicon rendering and round-trip/browser coverage. Review and test, then assemble a Wio-free release from the current committed baseline and this task's changes.

## Concrete Steps

Work in `/Users/idealatom/projects/portfolio-tracker`. Run targeted `npx vitest run` and Playwright regressions, then `npm run check`, `npm test`, `npx playwright test --workers=4`, `PUBLIC_DEMO_MODE=false npm run build`, Deno entry check and `git diff --check`. Repeat release checks on the Wio-free source tree before deployment. Publish to existing Supabase project `jbiscjsislapgbunqlfs` and Cloudflare Pages project `portfolio-tracker`, production branch `main`.

## Validation and Acceptance

Verify protocol token names/icons/contracts/amounts and networks, multiple protocol rows without double counting, fallback on incomplete or ambiguous details, signed group sums and unknown-value handling, ascending/descending groups, desktop/mobile sorting, simplified timestamps and dialog contracts. Verify website save/edit/remove, invalid URLs, persistence/export, favicon requests containing only the hostname, image failure fallbacks and all account name surfaces. Production checks are read-only; source data gains new metadata at the next regular successful sync.

## Idempotence and Recovery

No migration, database replacement, manual refresh or deletion is required. Keep Wio files and shared-file portions out of the commit and release. Deploy backend before frontend. Retain prior deployments for rollback and confirm canonical deployment plus the exact build fingerprint after publishing. Tests use disposable fixtures only.

## Artifacts and Notes

Baseline commit is `f7a1603`. Private captured DeBank HTML stays outside Git; committed fixtures use synthetic balances and addresses.

## Interfaces and Dependencies

Reuse Decimal, chain catalog, shared combobox, EntityIcon, existing JSON columns and transfer validation. Extend only optional visual metadata and source position fields. Financial calculation and account-total inclusion rules remain unchanged.
