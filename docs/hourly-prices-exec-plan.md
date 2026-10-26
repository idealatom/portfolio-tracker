# Verify and enable hourly price refresh

This ExecPlan follows `/Users/idealatom/.codex/PLANS.md` and records the live investigation and narrowly scoped release.

## Purpose / Big Picture

The user wants actual scheduled price updates every hour, with DeBank wallets still updating once per day. Verify successful external requests and persisted quote timestamps in the hosted Supabase project, rather than relying only on Cron dispatch success.

## Progress

- [x] (2026-10-26 19:03Z) Read live Cron, refresh history, quote timestamps and database gates.
- [x] (2026-10-26 19:05Z) Saved deployed Edge v15 metadata and source bundle in an ignored private release directory.
- [x] (2026-10-26 19:09Z) Same-runtime probe isolated Yahoo 429 to the default User-Agent; explicit `PortfolioTracker/1.0` returned HTTP 200. Removed the probe.
- [x] (2026-10-26 19:12Z) Added failing behavior tests, implemented the two source-line changes and hourly FX migration; all 333 tests and type checks passed in both the working directory and isolated release source.
- [x] (2026-10-26 19:13Z) Independent review found no actionable issues; final simplification retained the minimal implementation and existing helpers.
- [x] (2026-10-26 19:15Z) Deployed Edge v16 through the native Supabase CLI and applied the FX-only migration; verified service ACL and DeBank definition unchanged.
- [x] (2026-10-26 19:20Z) Observed an ordinary Cron invocation succeed with HTTP 200, no source errors, all four stock quotes updated, and 155 FX quotes updated. The next FX reservation is exactly one hour after its claim.

## Surprises & Discoveries

- Production `portfolio-refresh` is active on `*/5 * * * *`; dispatch succeeds, but most runs report source warnings.
- The deployed stock gate and live FX gate are both six hours. DeBank has a verified 24-hour automatic gate.
- Yahoo returns `stock_rate_limited` in production. Two local Yahoo requests succeed, so local requests alone cannot verify the hosted repair.
- Edge v15 is associated with source commit `2dd01423cec45c914c43ebf5e9eabf62a559c766`; the working directory contains unrelated unpublished changes.

## Decision Log

- Keep the existing five-minute dispatcher and change quote eligibility to one hour. Changing Cron to hourly would slow wallet scheduling, retries and multiple-user dispatch.
- Preserve DeBank code, SQL definitions and cadence. No portfolio records, observations or snapshots will be deleted or rewritten for this change.
- Diagnose the external provider in the same Edge runtime with a temporary authenticated, fixed-purpose probe before changing its adapter.

## Outcomes & Retrospective

Edge v16 and the one-hour FX function are deployed to `jbiscjsislapgbunqlfs`. The ordinary 19:20 UTC scheduler run (02:20 on October 27 in Asia/Bangkok) completed successfully and saved current quotes for ASST, VGT, SMH and URA, plus all 155 shared FX quotes. There were no source errors. The existing FX reservation expired naturally; the new reservation ends at 20:20:04 UTC, exactly one hour after the claim. DeBank's full SQL definition, service ACL and latest browser attempt are unchanged by this release. The existing five-minute dispatcher remains active. This observes one successful post-release scheduled cycle; the hourly boundary is additionally verified by automated tests and the deployed code/configuration.

## Context and Orientation

`src/lib/server/refresh.ts` selects held stock quotes due for refresh. `src/lib/server/stocks.ts` requests and validates Yahoo data. `public.claim_quote_refresh(text)` in `supabase/migrations/20261009061126_portfolio_initial.sql` controls the shared FX slot. `supabase/cron.sql` dispatches the API every five minutes. `public.reserve_browser_attempt` from `20261009204000_manual_debank_sync.sql` limits automatic DeBank attempts to 24 hours.

The intended production project is `jbiscjsislapgbunqlfs`, with `portfolio-api` v15 active at the start. Management API credentials remain in existing ignored environment files and must never appear in logs or committed files.

## Plan of Work

Confirm the hosted provider failure without changing user data. Extend existing refresh behavior tests for the one-hour boundary. Change the stock interval in place, and add a small SQL migration for the FX gate if hourly FX is deployed. Reuse the current release mechanism and exact deployed source baseline so unrelated work is not published. Observe an ordinary Cron invocation and verify quote timestamps, recorded provider errors, active function version and unchanged DeBank definition.

## Concrete Steps

Run commands from `/Users/idealatom/projects/portfolio-tracker`. The read-only audit is `node --env-file=.env --env-file=.env.deploy.local /private/tmp/portfolio-refresh-audit.mjs`; it writes a private diagnostic result in `/private/tmp`. Production source/config recovery artifacts are stored persistently at `.env.hourly-refresh-2026-10-26T19-04-51.537Z/`, excluded by `.gitignore` and restricted to the local user.

Use `npm test -- tests/integrations/stock-refresh.test.ts tests/integrations/stocks.test.ts` for focused checks, then `npm test` and `npm run check` for final verification. Record actual release and hosted acceptance commands below as they run.

The isolated source at `.env.hourly-refresh-2026-10-26T19-04-51.537Z/source` contains the deployed baseline plus exactly the two source-line changes. From that directory, `npm test` passed 333 tests and `npm run check` reported no errors or warnings. Release used `npx --yes supabase functions deploy portfolio-api --project-ref jbiscjsislapgbunqlfs --use-api --no-verify-jwt --import-map supabase/functions/deno.json --workdir <isolated-source>`, with the import-map path resolved absolutely by the release script. The FX SQL migration and its migration-history entry were committed together through the Management API.

## Validation and Acceptance

Tests must show that scheduled and open refreshes skip quotes younger than one hour and fetch at the one-hour boundary, while manual refresh keeps its existing one-minute gate. A real scheduler-triggered run must persist successful stock quotes with current fetch times. FX SQL must report a one-hour gate. Cron must remain active every five minutes and DeBank's SQL definition must remain unchanged. Distinguish fresh fetch time from the exchange's market timestamp, especially outside market hours.

## Idempotence and Recovery

Do not delete or reset persistent data. Preserve the original deployed function bundle and metadata before replacing code. Preserve the original FX function and slot configuration before applying the narrow configuration migration; do not rewrite portfolio data. Check production version and definitions again before release to detect concurrent drift. Temporary diagnostic functions contain no portfolio access and must be authenticated and removed after use. If release or verification fails, retain evidence and roll back only this task's code/config changes.

## Artifacts and Notes

- Initial audit time: 2026-10-26 19:03 UTC (2026-10-27 02:03 Asia/Bangkok).
- Source bundle SHA-256: `541f1b7a61e418bbc39ec9c5de5f030c10efa0187aa350984bf8a5e8b0b8ab06`.
- Existing `.env.position-terms-verification-2026-10-26T18-33-19.899Z.json` identifies the prior production source and v15 release.
- Persistent private release evidence includes `metadata.json`, `source.zip` (original ESZIP bundle), `prior-database.json`, `manifest.json`, `preflight.json`, `deployed-edge.json` and `deployed-database.json` under the ignored release directory. The FX function ACL and the entire DeBank function definition match the pre-release values.
- Final private evidence is `postflight.json` in the same release directory. Cron run `660211de-90b2-4d06-889a-612a4d8c2a7a` started at `2026-10-26T19:20:04.703525Z` and finished successfully at `19:20:06.518524Z`. `pg_net` response 5053 reports HTTP 200, no timeout/error and the same run ID. All four stock `fetchedAt` values are around `19:20:04.991Z`; their market timestamps are `19:19:45Z` or `19:20:03Z`. FX `next_allowed_at` is `2026-10-26T20:20:04.973283Z`.
- Final review and simplification found no actionable issues. Both source files differ from the prior deployed baseline by one line each; the scoped whitespace check passed. No portfolio deletion, reset, restoration or destructive data migration was performed. Keep the private pre-release source/configuration artifacts for recovery; no backup retention or independent disaster-recovery guarantee is claimed.

## Interfaces and Dependencies

The change uses the existing Supabase Management API, authenticated Edge API, PostgreSQL `pg_cron`/`pg_net`, Yahoo quote adapter, Frankfurter FX adapter and Vitest integration harness. It must not introduce a new price provider, new public API surface or extra persistent polling infrastructure without a demonstrated need.
