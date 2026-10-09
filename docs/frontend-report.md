# Frontend implementation

Implemented an English-only Svelte 5 workspace with Overview, Assets, Accounts, History, Settings, invitation sign-in and OAuth callback routes. The responsive layout uses a desktop sidebar, a mobile bottom navigation and asset cards from 360 px. Native labeled forms and dialogs support keyboard navigation and at least 44 px primary controls.

The interface reuses domain valuation, identity, formatting and validation. It includes independent price/balance freshness; exact ERC-20 identity and checksum copy; network names, verified image URLs with local fallback; private instrument identities; deposits and optional DeFi breakdown; account/position edits, closure, archive and restoration; explicit wallet-mode before/after confirmation; missing/stale values; and rounded-source estimates marked Approx. without fabricated cents.

Currency icons use the locally bundled, licensed flag-icons SVG assets, including composite regions, rather than emoji. Forms set English custom validity messages even when the browser locale differs. Instrument metadata is labeled independently from market-price availability; manual valuation remains available without a live feed. Icon origins share the same allowlist as the content security policy.

History uses locally owned range results, immutable saved classifications and compact summaries. Full, stale/carried and partial values are separate series; missing observations remain gaps. Category/account and position histories have separate requests, composition changes suppress percentages, and touch tooltips preserve source precision. Filters never change the portfolio total.

Settings includes timezone, safe JSON restoration preview, CSV selected-row preview and duplicate warnings, explicit confirmation, export date, source errors/retry times, measured operator quotas and invitations. Offline edits cannot report success. Sign-out/session changes clear local modal selections, and edit drafts clone nested data so Cancel leaves saved state untouched.

Review fixed invalid Svelte interpolation in HTML patterns, missing draft owner IDs, false success after failed store operations, stale detail fallbacks across sessions, nested draft mutation, misleading closed-position amounts, archive restoration routing, unrounded source presentation and history range interference.

Verification: all 10 Svelte components compile with zero compiler errors or warnings. Full Svelte type checking passed before final integration changes; final type/build and cross-browser desktop/mobile flow verification are run by the root task against the consolidated production artifact. The first desktop screen was visually inspected in Chromium. No production deployment or real account mutation was performed by this frontend task.
