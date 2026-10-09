# Domain implementation and verification

Implemented in `src/lib/domain/` with one Decimal.js configuration and decimal-string storage throughout. Current valuation keeps missing prices/FX unknown, signs liabilities once, isolates private manual prices, and handles account totals, matching-observation allocations and Unallocated without double counting. Instrument identities distinguish networks, contracts, exchanges and quote units. Validators enforce addresses, dates, field types and the shared-FX rule for cash/deposits.

History preserves observed classifications and quantities. Daily snapshots retain details; compact snapshots retain account/category summaries and a stable observation fingerprint. Comparisons suppress percentages for partial coverage, changed composition and nonpositive starting values. Background calculations do not renew manual observation dates.

Composition keys are fixed-size hashes, keeping hourly snapshots compact. Restore remaps known composition hashes using current holdings and detailed historical snapshots; an otherwise unknown composition that existed only in compact history keeps its opaque identity and is compared conservatively. The first post-restore observation cannot infer carry-only status from a compact point whose identifier-dependent fingerprint was removed during remapping.

Freshness defaults are seven days for manual prices, FX and last-close prices, and one day for automatic intraday prices and DeBank observations. Quantity confirmation age remains independent. Explicit provider stale flags take precedence, and old values stay visible instead of becoming zero.

Rounded source evidence is retained on observations, valued items, portfolio totals and compact summaries. Known rounding bounds are summed conservatively; missing bounds remain unknown. Money formatting accepts zero, one or two decimal places without converting financial strings through JavaScript numbers.

JSON transfer validates schemas, numbers, links, owner consistency, historical totals, compact summaries and quality, strips non-allowlisted fields, remaps private identifiers, and excludes imported quotes from current valuation. Exports use compact JSON to avoid multiplying large backup sizes with whitespace. CSV preview validates dates/timezones, exact instrument identities and manual modes, surfaces duplicates and row errors, and exports formula-safe cells while preserving legitimate negative DeFi totals.

Behavioral tests cover specification scenarios A01–A13, A17–A18, A27–A29, A31, A39–A42 and A50–A51 where applicable to the pure domain layer. This does not claim provider, database RLS or browser acceptance verification.

Review fixes included unmatched/null observation allocations, same-position identity changes, carry-only detection with compact snapshots and updated older components, cash identity/currency mismatch, invalid runtime boolean/metadata input, signed DeFi JSON/CSV values, import quality consistency, historical FX timestamps, reference remapping and secret-field exclusion. The final simplification pass shares classification constants and removes duplicated relationship checks.

Validation: `npm test -- tests/domain` (64 tests in 4 suites); whole-project type checking also run, with no domain diagnostics. See the final task report for final whole-project results and any deployment-only checks.
