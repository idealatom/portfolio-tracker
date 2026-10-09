# Improve asset browsing and selection

This living ExecPlan follows `/Users/idealatom/.codex/PLANS.md`.

## Purpose / Big Picture

Make the asset list easier to inspect: optional grouping with visible headers, descending value by default, reversible value sorting, a sub-dollar filter, multiple network checkboxes and network/token/protocol icons. Replace ambiguous account-breakdown copy and remove the Approx. dollar prefix throughout the application. Every select must support text search and alphabetical options.

## Progress

- [x] (2026-10-09) Inspected clean Git state, existing components, valuation model, parser and tests.
- [x] (2026-10-09) Implemented and verified shared searchable selections throughout existing forms, filters, settings and history.
- [x] (2026-10-09) Implemented asset filtering, value sorting, optional grouping and clear inclusion copy.
- [x] (2026-10-09) Preserved protocol/token icons through parsing, refresh and JSON transfer; added native/provider token fallbacks and local network icons.
- [x] (2026-10-09) Reviewed the full task diff, repaired findings, simplified repeated timezone options and obsolete CSS, and reran all checks.
- [x] (2026-10-09) Prepared an isolated release from `cde3dd2` containing only this task. Svelte check, 194 unit/integration/database tests, 75 browser cases, Deno entry check and production build passed. Wio changes were excluded, as explicitly requested.
- [ ] (2026-10-09) Commit this task and publish the verified release to the existing Cloudflare Pages project and Supabase function; verify both live targets.

## Surprises & Discoveries

DeBank account totals already include individual positions. `includedInTotal=false` is also used for inactive accounts/positions, so explanatory copy must distinguish those cases. Protocol logos are explicitly discarded in `sources.ts`; refresh currently preserves icons only for identified tokens. Positions are stored as JSON, so adding optional visual metadata needs no database migration.

Decorative token images with `aria-hidden=true` are still visible images, so parsing preserves them while continuing to exclude hidden balance text. Firefox and WebKit include UTC in their timezone enumeration, unlike Chromium; a Set prevents duplicate option keys. Parallel Wio import work appeared in the shared checkout during this task and was preserved without incorporating it into this review scope.

## Decision Log

- 2026-10-09: Use one searchable-select component for current duplicated native selects, preserving the existing visual design. Use the existing Decimal implementation for sorting and the dollar threshold. Unknown valuations stay visible and sort last; use absolute value for the threshold so significant debts remain visible.
- 2026-10-09: Default to an ungrouped list for a globally descending value order. Grouped rows retain value sorting within clearly separated groups.
- 2026-10-09: Preserve allowlisted source logos and use identity-based fallbacks, never symbol-only guesses. Existing DeBank data receives newly captured protocol logos on the next sync.
- 2026-10-09: Review found differing private labels could split one canonical instrument group and override value sorting. Cache each row's group and use one label per identity. A browser regression reproduced the failure before the fix and passed afterward.

## Outcomes & Retrospective

Completed locally. The list starts ungrouped and sorted by descending signed USD value. Unknown values remain last in both directions; the sub-dollar filter uses absolute values. Network filters combine selected chains. Group headers use a tinted background and accent border. All select controls share alphabetical text search, keyboard selection and correct Escape behavior. Approx. is removed while existing rounding and less-than semantics remain.

Final verification on the shared checkout: Svelte check found 0 errors and 0 warnings; all 210 unit/integration/database tests passed; all 80 browser cases passed across desktop Chromium, Android, Firefox, WebKit and iPhone; the production build and `git diff --check` passed. Totals include concurrent Wio tests added by another task. The existing build warning about chunks over 500 kB remains. A second read-only review confirmed the grouping fix and found no remaining actionable issues in this task.

At the end of local verification, no production deployment, live sync or persistent-data mutation had been performed. The user subsequently authorized committing and deploying only this task. Newly captured source logos appear for existing DeBank positions on their next successful sync. Unknown or unavailable logos retain a text fallback.

## Context and Orientation

The repository is a Svelte 5 client with domain calculations in `src/lib/domain`, DeBank HTML parsing in `src/lib/server/sources.ts` and refresh persistence in `src/lib/server/refresh.ts`. UI components live in `src/lib/components`; `display.ts` is the shared dollar formatter. Native selects exist in Assets, AssetForm, AccountForm, Settings and HistoryChart. Desktop and mobile asset markup share derived rows but use separate visual layouts.

## Plan of Work

Add meaningful parser/refresh and browser regression tests. Introduce the shared searchable selection UI and replace all current selects. Update Assets derived rows, group rendering, filtering and location icons. Extend safe logo extraction and propagation while keeping financial identity and valuation unchanged. Review the entire patch and run checks.

## Concrete Steps

Work in `/Users/idealatom/projects/portfolio-tracker`. Final commands run successfully: `npm run check`, `npm test`, `npx playwright test --workers=4`, `npm run build`, and `git diff --check`. Targeted tests were run before and after repairs. Browser fixtures and local demo data are disposable test data.

## Validation and Acceptance

Verify numeric ascending/descending sorting, stable unknown-value placement, no groups when disabled, multiple selected networks, exact $1 boundary and liabilities, search and alphabetical options including timezone and dynamic form choices. Verify trusted token/protocol logos survive refresh and untrusted image URLs are not fetched. Run desktop and mobile browser checks including no overflow, keyboard selection and form changes.

## Idempotence and Recovery

Edits affect code and package dependencies only. The authorized release updates static files and the Edge function without migrations, live refreshes or data mutations. Tests use isolated disposable fixtures. Review the diff to revert this task if necessary; preserve unrelated work.

## Artifacts and Notes

The tree was clean at start. Existing `selectOption` interactions were updated to exercise the user-facing combobox. Added browser regressions in `tests/e2e/asset-list.spec.ts` and extended source, refresh and transfer tests. Desktop/mobile screenshots were inspected during development. Release staging uses only this task's file contents; concurrent Wio changes remain in the working tree.

## Interfaces and Dependencies

Bits UI Combobox provides keyboard navigation and accessible selection, styled with existing CSS variables. Web3icons supplies selected local SVG assets; only used icons are imported. The implementation reuses `Position`, `Instrument`, `ValuedItem`, `chainById`, `iconOrigins` and Decimal. Optional `Position.iconUrl` is preserved through the existing JSON schema without a database migration. Financial identity and valuation rules remain unchanged.
