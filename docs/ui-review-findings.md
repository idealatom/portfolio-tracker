# UI review — 9 October 2026

This report records the independently reviewed implementation before the repair pass. Line references identify the reviewed code and may move during fixes. The coordinator owns repairs and regression verification; the list below is not a statement that findings remain unresolved.

Reviewed: the complete client store, all components and routes, CSP/static deployment configuration, API response envelopes, relevant database reads and mutations, domain display/history contracts, and specification §§12–14 and A01–A51. Existing browser tests were inspected. Build/check/browser suites were deliberately not rerun concurrently with the coordinator's test run.

## Findings

### UI-01 — P1: A new portfolio cannot select its first market-priced instrument

`supabase/migrations/20261009061126_portfolio_initial.sql:321` restricts the returned instrument catalogue to IDs already used by the user's positions. `src/lib/components/AssetForm.svelte:51` uses only that response for the verified-instrument selector. There is no separate catalogue/search request. A new portfolio therefore has no choices and can only create private manually valued securities/crypto; the market-price option requires an existing `instrumentId`.

Expose the small verified catalogue or a bounded catalogue search to authenticated users. Verify the complete empty-portfolio → select verified instrument → save market-priced position flow, while preserving exact network/exchange identity and private manual prices.

### UI-02 — P2: Late reads can replace newer confirmed state

`src/lib/client/portfolio.svelte.ts:59–64,115–139` accepts state/version from every completed response. `busy` is checked only before starting `load()`. A read of version N can start, a mutation can commit N+1, and the delayed read then restores N in the UI. The next edit uses the wrong portfolio version. `loadHistory()` has the same issue relative to mutations.

Reject decreasing versions and track history-request ordering. Verify delayed read responses cannot replace a newer mutation or a later range selection.

### UI-03 — P2: Shared history responses replace another chart's selected range

`src/lib/client/portfolio.svelte.ts:61,131–139,200,210` stores every response in the same `data.snapshots`. `src/lib/server/api.ts:38–43,130,139` returns the database's default 365-day, summary-only history after mutations. An ALL selection covering more than a year is truncated after a save/refresh. An open position chart loses its required item details. Opening a 30-day detail chart also replaces the underlying chart's ALL history, and closing the modal does not restore that range.

Keep current portfolio state separate from chart requests, or preserve/reload the active requested range and detail level consistently. Verify ALL history through save/refresh, overlapping ranges, and opening/closing a detail modal.

### UI-04 — P2: Rounded source values are displayed as exact cents

`src/lib/components/Workspace.svelte:61–64`, `Accounts.svelte:19`, `Assets.svelte:43,47`, `AssetDetails.svelte:17`, and `HistoryChart.svelte:71,84,87` always use a two-decimal money formatter. No UI code reads source `precision` or rounding tolerance. The live DeBank capture reporting a rounded USD 113054 ±0.50 would appear as `$113,054.00`, without `Approx.`. This contradicts §12.5/A35.

Use a shared precision-aware valuation formatter, propagate uncertainty through totals and historical aggregates, and distinguish exact manual values from rounded source values. Verify current totals, breakdowns and historical values use the same rule.

### UI-05 — P2: A changed auth identity can retain another user's modal state

The client store clears its own data on auth changes, but `Workspace.svelte:17–21` retains selected/editing records and `modal`. The detail modal at line 78 falls back to `selectedPosition` if the position is missing from newly loaded data. An auth event propagated from another tab can therefore reopen an old position name/note in the new user's workspace even though the server is isolated.

Reset/remount user-specific UI state whenever the auth identity changes; never fall back to a record belonging to the previous identity. Verify an open detail/edit modal across sign-out and a second account's sign-in.

### UI-06 — P2: Cancelling a DeFi edit can change loaded state without saving

`AssetForm.svelte:9` shallow-copies an existing position, retaining its nested reactive `breakdown`; line 78 writes directly into that nested object. This behavior was confirmed in a standalone probe using the installed Svelte proxy implementation: changing `draft.breakdown.supplyUsd` after spreading an existing proxy changed both the draft and original from `100` to `200`.

Initialize editable drafts from a deep nonreactive snapshot. Verify editing a breakdown and cancelling leaves both the saved and currently displayed values unchanged.

### UI-07 — P2: Partial DeBank results and source age are obscured

`Accounts.svelte:18–20` labels any existing observation `Last sync successful` unless a current error is present. Accepted partial results with `detailComplete=false` are not represented as a partial sync state; the incomplete-breakdown note only appears in account-total mode. Neither account nor position UI reads `sourceAge`/`sourceUpdatedAt`, so fetched time can appear to represent the source's freshness. Both live captures in this session were partial.

Display accepted total / incomplete breakdown explicitly in both modes, preserve failure status beside older successful values, and show retrieval time separately from approximate source age. Cover §§12.3 and A47–A48.

### UI-08 — P2: Token icons are never rendered; mobile token rows omit the network

`Assets.svelte:40,47` and `AssetDetails.svelte:17` always render initials; `Instrument.iconUrl` is not consumed. The mobile row also omits network identity, so the same symbol on two chains is indistinguishable until opening details. This misses §§12.2–12.3/A42–A43.

Reuse one safe icon/fallback component and include network text/badge in compact rows. Verify a valid logo, rejected/broken URL fallback and equal symbols on different networks; allow only approved image origins.

### UI-09 — P2: "Sign out of this device" signs out every device

`Settings.svelte:25` promises a device-local operation, but `portfolio.svelte.ts:180` calls `client.auth.signOut()` without a scope and ignores the returned error. [Supabase documents `global` as the default scope](https://supabase.com/docs/reference/javascript/auth-signout).

Use `scope: 'local'` and handle errors while keeping private UI data cleared. Verify the operation does not revoke another device's session.

### UI-10 — P2: Invalid or already redeemed invitation blocks normal portfolio loading

`portfolio.svelte.ts:119–124` redeems the stored invitation before every read and removes it only after a successful response. The database rejects a token for an already active profile, and rejects reused tokens. An active user opening an invitation, or a new user whose successful redemption response was lost, becomes stuck retrying activation instead of reading their portfolio.

Read the current profile independently of invitation failure and remove terminal invalid/used tokens safely. Preserve the visible activation error and allow a replacement token. Verify existing-member links, expired/reused links and a lost response after successful redemption.

### UI-11 — P3: Backup filenames omit the time

`portfolio.svelte.ts:222` uses only `YYYY-MM-DD`, contrary to §14.1's dated/timed new backup requirement. Include a filesystem-safe full timestamp to make distinct exports explicit instead of relying on the browser's duplicate-name behavior.

## Positive checks and verification limits

- UI interpolation does not inject API/CSV text as HTML. Explorer links use the chain registry; public wallet links have fixed hosts. Static headers restrict framing/referrers, and generated CSP limits script/connect/image origins.
- Financial editing uses decimal strings, shared validation and server confirmation. Offline mutation handling does not claim `Saved`. JSON restoration into a nonempty portfolio remains blocked; CSV requires preview and explicit row selection.
- Responsive layouts, native dialog keyboard behavior, visible focus styles, text statuses, reduced motion and English number/date formatting are present. The coordinator's browser suite owns runtime verification at 360 px and across engines.
- No real Supabase project is configured yet. OAuth callback, invitation activation, deployed RLS/Cron and cross-device cloud behavior still require live verification after credentials and project setup; static review and local tests do not establish those results.

## Repair and verification result

All eleven findings were repaired. The final local gate passed 157 unit/database/API/client tests, 55 browser scenarios across five desktop/mobile profiles, and Svelte/TypeScript checking with zero errors or warnings. Browser coverage includes a Russian-language iPhone profile, JSON restore into an empty session, blocked populated restore, CSV duplicate selection, edit/close/history, account archive/restore, canceled DeFi drafts and full ERC-20 identity. No uncaught browser errors remained.

Client regression tests cover decreasing response versions, independent history reads, stale/expired invitations, session invalidation, local sign-out and deactivated workspace access. Real PostgreSQL HTTP tests cover the empty user's public instrument catalogue and private metadata isolation. Domain tests preserve approximate precision in valuations, groups and compact history. Manual source inspection confirmed session-bound modal cleanup, safe image origins and fallback, explicit partial source state and timed export filenames.

The final simplification pass removed obsolete emoji currency code, redundant registry checks and duplicated icon-origin lists. Local SVG flags include their distribution license; the currency catalogue was checked against dated official SIX lists. A final browser run found and repaired an unhandled chart-module import rejection on rapid Safari navigation before all 55 scenarios passed.

Hosted OAuth, invitation delivery/activation in a real project, cross-device cloud persistence, Cron and Edge memory/CPU checks remain pending the user's Supabase project access. Local tests do not establish those hosted results.

The public Pages deployment was also checked. A first-deployment wildcard redirect loop was repaired by using `index.html` and native Pages SPA routing. The corrected site passed six direct routes in both Chromium and mobile WebKit, with zero page errors and the expected setup screen until Supabase is connected.
