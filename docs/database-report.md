> **Historical.** Written for the hosted, multi-user version that ran on Supabase and Cloudflare until November 2026. The app is now a single-user server (see the README); invitations, the operator, row-level security and the hosted limits described here no longer exist.

# Database implementation and RPC contract

Apply every SQL file in `supabase/migrations` in version order. Initial migration `20261009061126_portfolio_initial.sql` creates application tables and functions; additive migration `20261009085356_bounded_snapshot_items.sql` adds bounded history reads. Both are installed on Supabase project `jbiscjsislapgbunqlfs`, which was verified empty before initialization; no pre-existing user data was replaced or reset. Database tests execute the migrations against fresh, memory-only PGlite PostgreSQL instances with test-only Supabase Auth roles and claims. Hosted evidence is recorded in `docs/supabase-report.md`.

## Storage and access

Private records carry `owner_id`. Account/position/observation/snapshot relationships include the owner in their foreign keys. RLS requires an active profile and matching verified Auth subject. Inactive users can read their own activation status only. Browser roles can read permitted rows but cannot mutate tables or execute trusted mutation functions. Invitations, provider quotas, and global executor state are server-only. Operator status is stored in `profiles`, never read from user metadata.

Migration grants and revokes target application tables and exact function signatures. Unrelated managed objects and overloads such as `get_profile(text)` keep their existing privileges. This source refinement was made after the initial hosted application: the migration version remains `20261009061126`, and no remote schema or migration-history change was made for the refinement. The verified initial target had no unrelated overloads, so its application privileges are equivalent.

An active user receives the small service-approved public instrument catalog even before holding an instrument, plus only their own restored private metadata. The catalog starts empty; the application does not fabricate verified instruments or source permissions. Quote availability remains independent of metadata selection.

Domain records are stored as JSONB using decimal strings. Financial columns are generated PostgreSQL `numeric` values derived from that JSONB, so there are no independently writable representations to disagree. Snapshot items are immutable and stored separately from their header; `get_portfolio` assembles the canonical domain response. Private manual prices never enter the shared quote table. Restored instrument metadata remains private to its owner; imported source quotes never replace current shared quotes.

The schema permits 10 activated users, and per owner up to 10 wallets with DeBank sync enabled and 200 open manual positions. A paused or archived wallet keeps its address reserved. Permanent deletion frees the address and removes the account's observations and positions. Past snapshots keep their recorded values. New observations and snapshots are written in the same transaction as the state change. Whole-portfolio revision locking prevents stale refresh responses or another device from silently overwriting newer changes. Changed records carry the next integer version; unchanged records retain their current version; new records start at 1.

At 95% of the configured database allowance, new invitation activation and optional automatic intraday snapshots pause. Existing records, reads, export, and mandatory manual saves remain available subject to actual database capacity; this guard neither deletes data nor purchases storage. The operator sees measured usage for 70%/85% warnings and can also pause registrations explicitly.

## RPCs

All functions below except `get_profile` and `get_portfolio` require the server service role. The Edge handler must derive `p_owner_id` from `getUser()` for interactive requests. Never accept the owner from a browser payload. `get_profile`/`get_portfolio` also verify caller ownership when invoked with the authenticated role.

| Function | Arguments | Result |
| --- | --- | --- |
| `get_profile` | `p_owner_id uuid = auth.uid()` | `{activated,isOperator}`; an absent profile returns false/false |
| `get_portfolio` | `p_owner_id uuid = auth.uid()`, `p_history_from timestamptz = now()-365 days`, `p_history_to timestamptz = now()`, `p_history_details boolean = false` | Canonical `PortfolioData` plus `version`; chart reads omit historical items; export reads all headers with null bounds, then fetches details in bounded batches |
| `get_history_status` | `p_owner_id uuid` | `{snapshots,holdings}`: whether any snapshot exists and whether any counted a holding. The app's plain read sends the state without snapshots plus these two facts; service role only |
| `get_snapshot_items` | `p_owner_id uuid`, `p_snapshot_ids uuid[]` | Scalar JSON array of `{snapshotId,item}`; at most 20 IDs before deduplication; empty batch accepted, foreign IDs omitted, null or multidimensional arrays rejected; service role only |
| `bootstrap_operator` | `p_owner_id uuid` | Activate the first operator only; explicit operator setup, unavailable to browser roles |
| `issue_invitation` | `p_owner_id uuid`, `p_token_hash text` | `{id,expiresAt}`; caller must be an active operator; lowercase SHA-256 hex only; seven-day expiry |
| `redeem_invitation` | `p_owner_id uuid`, `p_token_hash text` | Activate a single-use invitation under a global activation lock and return profile status |
| `get_operation_result` | `p_owner_id uuid`, `p_idempotency_key text` | Previous `{version,snapshotId,replayed,action}` or null; permits early retry recognition before optimistic checks |
| `get_refresh_status` | `p_owner_id uuid` | Latest sanitized run status, errors, cursor, timestamps, and next available time; no lease token |
| `get_operator_status` | `p_owner_id uuid` | Operator-only measured PostgreSQL database bytes/percentage, activation count, registration pause, and today's application browser ledger; no other user's financial records |
| `commit_portfolio` | `p_owner_id uuid`, `p_expected_version bigint`, `p_idempotency_key text`, `p_state jsonb`, `p_snapshot jsonb`, `p_action text`, `p_observations jsonb = []` | `{version,snapshotId,replayed}` |
| `restore_portfolio` | `p_owner_id uuid`, `p_expected_version bigint`, `p_idempotency_key text`, `p_data jsonb` | Empty-portfolio-only atomic restore and replay protection |
| `store_quotes` | `p_quotes jsonb`, `p_instruments jsonb = []` | Store trusted normalized sources; older source timestamps cannot replace newer quotes; existing instrument identity is immutable |
| `claim_quote_refresh` | `p_source text` (`fx`, `crypto`, `equity`) | Boolean atomic global claim; 1 hour / 1 hour / 24 hours respectively; Yahoo holdings use the separate hourly gate in `runRefresh` |
| `acquire_refresh` | `p_owner_id uuid`, `p_trigger text` (`manual`, `open`, `cron`, `daily`) | `{status,runId,leaseToken,version,cursor,nextAvailableAt}` when acquired; running/deferred responses omit the lease token |
| `reserve_browser_attempt` | `p_run_id uuid`, `p_lease_token uuid`, `p_account_id uuid`, `p_retry_of uuid = null` | `{status,attemptId,accountVersion,remainingSeconds}` or `{status,reason,nextAvailableAt}` |
| `finish_browser_attempt` | `p_attempt_id uuid`, `p_run_id uuid`, `p_lease_token uuid`, `p_measured_seconds numeric = null`, `p_outcome text = success`, `p_error text = null`, `p_retry_after timestamptz = null` | Complete and reconcile the reservation once; outcomes: `success`, `temporary_error`, `error`, `unknown` |
| `finish_refresh` | `p_run_id uuid`, `p_lease_token uuid`, `p_status text`, `p_errors jsonb = []`, `p_cursor integer = 0` | `{id,status,cursor,errors,finishedAt}`; status: success/partial/error/deferred |
| `due_users` | `p_limit integer = 1` | Fairly rotated active `{ownerId,dailyDue}` entries, excluding live leases; limit bounded at 10 |

`commit_portfolio.p_state` contains every existing account and position plus settings when changed. Omitting existing records is rejected, preventing accidental deletion. It does not trust supplied owner fields. A changed account, position, or observation requires the server-calculated snapshot. Automatic intraday snapshots are capped at one per hour; valid current source updates still commit when that point is suppressed. Daily snapshots have a unique owner/UTC-date constraint.

Before restore, the server validates the full export with the canonical domain validator, reassigns ownership and IDs, resets live record versions to 1, and calculates an import snapshot if the export has no history. The database rejects a nonempty target. Replacement of an existing portfolio is deliberately unavailable until the specification's independent durable backup and isolated restore-verification procedure is supplied; export and ordinary editing remain available.

## Refresh budget

The owner lease lasts 90 seconds. The browser executor is global, also leased for 90 seconds, and permits at most one start per 10 seconds. Each invocation may reserve one browser attempt. Each attempt reserves 45 seconds before the external call. The application cap is 420 seconds per UTC day; manual requests may consume at most 105 seconds, retaining 315 seconds for scheduled work. This is an application ledger, not a claim about remaining Cloudflare billing allowance when another application shares the account.

Measured browser usage reconciles the reserved charge. A missing measurement keeps the full 45-second charge. Unknown remote completion also keeps the executor lease until expiry. Temporary failure may have one separate explicitly linked retry; retry chains and retries after unknown completion are rejected. Account attempts are otherwise separated by six hours for manual work and 24 hours for scheduled work. `Retry-After` can extend either gate.

Source claims reserve their interval before the network request, including unsuccessful requests, to avoid repeated five-minute Cron calls hammering a failing supplier. The fair dispatcher does not manufacture history for missed days; daily work is due after 00:10 UTC and writes the current observation only.

## Deployment boundary and verification

Local config leaves Google OAuth disabled until credentials and permitted domains are configured. `portfolio-api` has platform JWT pre-verification disabled because the handler verifies interactive users and separately validates the Cron secret. Deploying this setting without the handler's authentication checks is unsafe.

The database tests exercise actual PostgreSQL RLS and grants as separate authenticated subjects, inactive access, single-use invitation redemption and activation caps, precise decimals, transactional rollback, optimistic conflict, immutable history, foreign owner references, direct derived-data write rejection, restoration and import replay, private imported quotes, refresh lease ownership, total/manual browser budgets, archive address uniqueness, shared quote throttling, and stale source protection. PGlite uses one connection; it verifies locking statements and uniqueness behavior but does not replace a hosted multi-connection race test or hosted Auth/OAuth/Cron verification. No hosted deployment, production mutation, backup scheduling, or recovery guarantee is asserted by these local checks.

`node --experimental-strip-types tests/database/benchmark.ts` creates only disposable in-memory rows: 10 users, 100 positions each, 365 daily headers per user, and 90 days of details (90,000 historical items). Measured PostgreSQL size including indexes was **107.77 MB**. One owner's yearly summary response was **308 KB / 5 ms**; the full-history RPC response was **6.66 MB / 158 ms**. The actual compact JSON backup was **6.62 MB** and passed canonical import validation with no issues.

`FULL_YEAR_DETAILS=1 node --experimental-strip-types tests/database/benchmark.ts` also tested a full year of details: **365,000 historical items**, **391.35 MB** including indexes, a yearly summary response of **307 KB / 5 ms**, and a complete per-owner RPC response of **26.07 MB / 636 ms**. The actual compact JSON backup was **26,035,560 bytes**, serialized in **137 ms**, and passed canonical import validation with no issues in **410 ms**. That dataset already consumes about **78.3%** of the application's conservative 500 MB allowance and should trigger the 70% operator warning. This is a measured fixture, not a capacity guarantee for richer real records.

The maximum 200-position portfolio calculation was repeated 100 times; local Node median was **1.347 ms**, p95 **1.578 ms** after cryptographic composition fingerprints were added. These local measurements exclude hosted network time. The subsequent hosted 100-position annual export passed after replacing monolithic history aggregation with bounded item batches; its exact bytes, timing and worker CPU are recorded in `docs/supabase-report.md`. New compact intraday points store summary headers without item rows. No existing user history is deleted or compacted: a retention/deletion policy requires explicit product agreement and the data-preservation procedure before implementation.
