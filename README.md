# Portfolio Tracker

A private, English-only portfolio tracker built with SvelteKit, Supabase PostgreSQL/Auth/Edge Functions, and Cloudflare Pages. It tracks confirmed balances and observations. Per-position ROI is shown when an entry price is recorded; portfolio-level returns and tax accounting are not tracked.

The configured deployment is live at https://portfolio-tracker-2mw.pages.dev with Google-only sign-in, an activated operator, invitations, both supplied EVM wallets and automatic DeBank refresh. Hosted acceptance and measured limits are recorded in `docs/supabase-report.md`. DeBank can return incomplete visible details. Stock and ETF quotes refresh hourly from Yahoo Finance; DeBank wallet tokens are priced hourly by DefiLlama; other assets use manual prices.

Source: https://github.com/idealatom/portfolio-tracker (private). DeBank imports require a completed update with a reported source age below five minutes; stale or unknown-age responses keep the previous balances. The shared 420-second browser budget renews daily at 00:00 UTC. It is an application allowance within Cloudflare Free's 600 seconds/day, not a monthly limit.

## Run locally

Use Node 22.17 or newer.

```sh
npm ci
npm run dev
```

Without configuration, the application displays a connection setup screen. To exercise the application with an explicitly local, empty demo workspace:

```sh
PUBLIC_DEMO_MODE=true npm run dev
```

Demo mode is restricted to `localhost` and `127.0.0.1`. Its data is isolated in the current browser session; it does not represent a cloud portfolio or cross-device persistence. It uses the same mutation validation and decimal calculations as the server.

The demo starts empty. For a realistic sample portfolio, run `node scripts/demo-seed.ts > demo.json` and store the file's contents as `sessionStorage['portfolio-demo']` in the demo tab, then reload.

## Contributing

Work on a branch and open a pull request against `main`. GitHub Actions runs the type check, the tests and the desktop browser tests on every pull request. Only the owner lands work on `main` and deploys. [`AGENTS.md`](AGENTS.md) describes the workflow for people and their AI agents: branches and worktrees, the checks to run, pull requests and releases.

## Verify

```sh
npm run check
npm test
npm run build
npx playwright install chromium firefox webkit
npm run test:e2e
```

SQL tests execute the real migration in an isolated in-memory PostgreSQL instance with test-only Auth claims. They never connect to a development or production database. Browser tests use the local demo. Hosted OAuth, concurrent sessions, Cron and Edge runtime checks require a configured Supabase project.

`scripts/supabase-smoke.mjs` is a separate, opt-in hosted check for the explicitly identified deployment. It creates two disposable Auth users, verifies real persistence, tenant isolation and concurrent edits, then removes only its marked test records. `--daily-cron` also makes one populated test portfolio eligible for the existing Cron job and waits up to seven minutes for a detailed USD 100.25 daily snapshot; it never invokes or reschedules Cron itself. This mode requires the active five-minute job, UTC time between 00:10 and 23:52, and no other active profile awaiting its first dispatch. Normal shared FX refresh may run; FX unavailability is reported separately from daily-snapshot success. Cleanup disables the marked profile and waits up to two minutes for an existing refresh lease before removing test data. `--large-export` uses one disposable user and a capacity-limited annual-history fixture; `--position-limit` uses one user with 200 current positions and one detailed snapshot, then measures a real Edge mutation that recalculates the exact portfolio total. `--check-large-fixture` and `--check-position-fixture` validate the corresponding fixtures entirely offline. Hosted modes require password authentication for temporary test accounts; they do not verify Google OAuth. Run hosted modes only with `RUN_HOSTED_SMOKE=1` and the public configuration plus management token in the environment. See `docs/supabase-report.md` for completed runs and remaining provider checks.

## Application

- Accounts for banks, brokers, exchanges, public EVM wallets and watch-only Bitcoin wallets. Open **Details** to archive, restore or permanently delete an account. Deleting removes its positions and balance observations; past portfolio totals keep their recorded values. Wallet addresses and Bitcoin account keys are unique per portfolio, including archived accounts. The app flags matching account names for review.
- Cash in ISO currencies, deposits, listed stocks/ETFs, private pre-IPO and venture investments, crypto and DeFi; separate balance and price timestamps.
- Decimal-string money and quantities, explicit liabilities, incomplete/stale valuation and mutually exclusive address totals/details.
- Historical observations, composition changes, category/account views and value change without claiming ROI.
- Private manual instrument metadata including exchange, quote currency, chain and full checksum contract address.
- Shared FX, conservative DeBank parsing, bounded background refresh, persisted quota/lease controls and failure retention.
- Owner-isolated Google sign-in and single-use operator-issued invitations.
- JSON backup/validated empty-portfolio restore and CSV export/selected-row append after preview.

Listed stocks and ETFs use Yahoo Finance quotes. DeBank wallets report what is held (tokens, networks, contracts, amounts, DeFi breakdowns); each token is then priced from the free DefiLlama coins API by chain and contract address, so the same token has one price in every wallet. See [DeBank amounts, market prices](#debank-amounts-market-prices). Manual prices are fully supported. Cash never accepts a private FX override. DeBank import has an operator-controlled readiness gate; successful HTML retrieval alone does not enable it.

The verified-instrument selector exposes the small, service-managed public catalog even before a user owns an instrument. There is no fabricated catalog or price-feed seed: an approved source populates public metadata through the service-only `store_quotes` RPC after its identity and usage rights are checked. Until then the selector is empty and users can enter private manual instrument metadata. Metadata availability alone does not imply an automatic quote. Restored private metadata remains visible only to its owner.

## DeBank amounts, market prices

A DeBank sync (daily, or **Sync DeBank**) records amounts only. Use **Pause sync** in Accounts to skip balance checks for a wallet while keeping its last recorded holdings and market pricing. Resume when you want it checked again. Every token row and every DeFi row with a token amount (supplied, borrowed, staked) is valued as amount × the latest DefiLlama price for that token on that network; a borrowed amount counts as debt. Prices refresh hourly per owner, and a sync fetches fresh prices for the wallet it reads.

- **Shared instruments.** A priced token becomes the shared instrument `defillama:<chain id>:<contract | native>`. Native coins use DefiLlama's CoinGecko key (ETH on L2s as `coingecko:ethereum`, HYPE as `coingecko:hyperliquid`).
- **Fallbacks.** A token DefiLlama does not price, prices with a confidence below 0.9, or values more than 20% away from DeBank's own value (for holdings of at least $25) keeps DeBank's value from the last sync and is labelled as such. A mismatch is reported on the wallet as `price mismatch`. Net DeFi positions without a token breakdown keep DeBank's value.
- **Wallet total.** DeBank wallets are valued by the sum of their positions. A position missing from the latest sync is closed. What DeBank's total counts beyond its listed rows stays as the wallet remainder at DeBank's value until the next sync: **Other tokens** within the rounding tolerance, **Not itemized** (with a warning) beyond it.
- **Availability.** Wallet tokens are available; DeFi rows that DeBank labels Locked or Vesting are locked without a date.
- **Change column.** Every stored market quote (crypto and stocks) adds an hourly point to `price_history`. Each newly held instrument also loads its recent history once: DefiLlama tokens 30 days every four hours plus the last 7 days hourly, Yahoo tickers about a month of hourly bars. Market-priced positions compare against that history, a foreign-currency quote converted at today's rate so the change is the asset's own price move; other positions compare saved daily snapshots, using one price per asset. Points older than 35 days thin to one per day. The column loads its history with one `position_history` request, started alongside the portfolio and shared by every view for ten minutes: the daily detailed snapshots of the period with only the fields that price a holding (about 0.3 MB for 30 days instead of 2.7 MB), plus market prices.

The DefiLlama terms grant a personal, non-commercial licence and prohibit republishing its data without permission. The owner accepted this for a private app shared with invited users (decision of 2026-11-14).

## Entry price, exit commissions and availability

Use **Private investments** for unlisted pre-IPO, venture and other private holdings. A name and manual total value are enough when the share count and entry price are unknown. After listing, choose **Stocks** and a verified ticker to use the existing automatic quote refresh. Entry price, general commission and profit commission are optional position fields shared across manually recorded assets with a quantity. Blank commissions mean zero. Entry price and currency remain separate from the quote; each position keeps its own terms.

Held Yahoo stock/ETF quotes, DefiLlama crypto prices and shared FX rates refresh once per clock hour, together, in the five-minute dispatcher's first run after hh:00. **Refresh prices** updates every held price older than a minute and loads any missing history at once; only the request time budget limits a run. DeBank wallets remain on a separate 24-hour automatic interval. Fetch time records a successful request; the actual market/source timestamp may be older when the market is closed or the source publishes daily rates.

Net value = current share value − invested amount × general commission − positive gross gain × profit commission. Both commissions are payable at exit; the profit commission is calculated before the general commission. Market positions without quotes use the recorded entry price; a failed refresh retains an existing quote. Missing required FX leaves the value unknown. Details show the invested amount, gross value, commissions, net proceeds and net profit/loss. The asset list shows ROI for positions with an entry price: net profit divided by invested capital, in the entry currency, after exit commissions. It excludes payouts and realized gains; missing inputs show an unavailable ROI.

Manual positions of every asset type support **Available**, **Locked until a date**, and **Locked — date unknown**. Newly selected unlock dates start at midnight UTC; ordinary edits preserve the exact timestamp of an imported lock. The displayed status updates automatically. Locked assets remain in net worth. Source-managed DeBank positions retain their existing read-only editing rules.

Overview includes an availability chart and a list of locked holdings, sorted by unlock date with days remaining. Undated locks remain in the list as unknown-date locks. The chart uses independent positive asset balances, excludes liabilities, and labels account totals without lock details as **Unknown availability**. Asset lists show padlock icons and support combined asset-type and availability filters. Every column of the asset table sorts, the asset name too. The gear beside the table chooses which columns show (Asset and Value always do); the choice is saved in the browser and applies to the overview, the Assets page and account dialogs. An outdated market price or DeBank amount shows as a clock beside that figure, with the reason in its tooltip, or beside the value when that column is hidden.

JSON and CSV transfers retain private investment types, entry prices, commissions and availability. CSV adds optional `asset_name`, `entry_price`, `fee_percent`, `profit_fee_percent`, `locked`, `unlock_at`, and `withdrawal_restriction` columns; existing CSV headers remain accepted. Apply migrations through `20261027011000_private_instrument_constraints.sql` before deploying the updated API and UI. Local tests do not apply migrations to a hosted database.

## Track a Bitcoin wallet

Choose **Accounts → Add Bitcoin wallet** and paste a Bitcoin mainnet account public key. A `ypub` selects Nested SegWit (addresses starting with `3`); a `zpub` selects Native SegWit (`bc1q`). An `xpub` in Automatic mode checks Legacy (`1`), Nested SegWit and Native SegWit. You can select a known format for an `xpub`. If a converted `ypub` or `zpub` carries its original `xpub` checksum, the tracker verifies it against the original version bytes and accepts it with the selected address format.

The sync checks both receive and change addresses under the account key. It stops after 20 consecutive addresses without confirmed activity per format and branch, with a safety cap of 200 addresses per branch. A wallet with a longer unused gap, another account key, multisig or Taproot is outside this scan. Account details show formats with confirmed transaction history, including formats whose balance has already been spent.

**Sync Bitcoin** checks the wallet now. The existing dispatcher checks due wallets daily, and DefiLlama quotes revalue BTC hourly. Bitcoin contributes one position per account, using the exact confirmed amount within the scanned range. An unsuccessful or incomplete scan keeps the previous balance. Before the first successful scan its balance is unknown.

The account key stays in your portfolio and its JSON backups. The server derives addresses and queries the [Esplora address API](https://github.com/Blockstream/esplora/blob/master/API.md#get-addressaddress) at Blockstream. An operator can optionally set `BITCOIN_ESPLORA_URL` to the base URL of their own mainnet Esplora instance. Apply the Bitcoin wallet migration before running the updated Edge function and UI.

## Connect a fresh Supabase project

Create a Free project. Before applying the migration, confirm that the target is the intended new project and contains no valuable existing data. The initial migration is not a reset/repair procedure for an existing database. Do not delete or recreate a database to recover from an error.

1. Apply all `supabase/migrations/*.sql` files in version order using the project SQL editor or an authenticated Supabase CLI linked to that exact new project.
2. Enable Google OAuth in Supabase Auth. Configure the Google callback using the URI supplied by Supabase. Set the app Site URL and allowed redirect URL to your final Pages domain and `/auth/callback`; allow localhost only for development.
3. Copy `.env.example` to `.env` and set `PUBLIC_SUPABASE_URL` and `PUBLIC_SUPABASE_ANON_KEY` (the public/publishable key). Keep `PUBLIC_DEMO_MODE=false` in deployed builds.
4. Set Edge secrets: `APP_ORIGIN` to the final HTTPS app origin, `CRON_SECRET` to a cryptographically random server-only value, and, when ready, `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_BROWSER_TOKEN`, `DEBANK_IMPORT_VERIFIED`. Hosted functions receive `SUPABASE_URL` and key dictionaries: this function selects the `default` entries from `SUPABASE_PUBLISHABLE_KEYS` and `SUPABASE_SECRET_KEYS`, falling back to `SUPABASE_ANON_KEY` and `SUPABASE_SERVICE_ROLE_KEY` when modern defaults are absent. Malformed dictionaries fail initialization without displaying their contents. The frontend's existing `PUBLIC_SUPABASE_ANON_KEY` setting accepts a publishable key or legacy anon key. Never put a secret/service-role key, Cron secret or Cloudflare token into `PUBLIC_*` variables or the frontend. See [Supabase key migration](https://supabase.com/docs/guides/getting-started/migrating-to-new-api-keys) and [function environment variables](https://supabase.com/docs/guides/functions/secrets).

5. Deploy `supabase/functions/portfolio-api` using its `deno.json` import map. The function performs its own verified user authentication and separate scheduler authentication; `verify_jwt=false` in `supabase/config.toml` is required for the scheduler path, not an authorization bypass.
6. Sign in once with the operator Google account, then activate that exact Auth user UUID from the protected SQL editor. The bootstrap RPC requires a service claim, which this trusted administrative transaction sets locally and clears on commit:

   ```sql
   begin;
   set local request.jwt.claims = '{"role":"service_role"}';
   select public.bootstrap_operator('<auth-user-uuid>'::uuid);
   commit;
   ```

   This only bootstraps the first operator. The normal UI never accepts an operator role from user metadata.
7. Configure the Vault-backed Cron template supplied in `supabase/cron.sql`. Verify a real scheduled invocation, daily snapshot, bounded retries and a second independent user's isolation before inviting others.

Opaque `sb_secret_*` keys authenticate server RPCs through `apikey` only; legacy service-role JWTs retain their bearer header. User requests always supply their separate session JWT in `Authorization`, verified through Supabase Auth with the public key on `apikey`. An API key alone does not create a user session. See [Supabase authorization headers](https://supabase.com/docs/guides/functions/auth-headers).

Supabase Free can pause inactive projects and does not include automatic database backups/PITR. Export privately and arrange durable independent backup and restore verification appropriate to your data. The application blocks replacement of a nonempty portfolio until that protective workflow exists; it does not silently clear data.

## Cloudflare Pages

The authorized project is `portfolio-tracker`, with production branch `main` and domain [portfolio-tracker-2mw.pages.dev](https://portfolio-tracker-2mw.pages.dev). It serves only the static `build` directory. Rebuild after changing public Supabase configuration. The generated `index.html` uses Cloudflare Pages' built-in SPA fallback for direct navigation and OAuth callback reloads; do not add a wildcard rewrite to an `.html` file, because Pages canonicalizes those paths. The content security policy is generated with hashes for Svelte's bootstrap script; response headers disallow framing.

Cloudflare account and Browser Run checks are recorded in `docs/cloudflare-report.md`. Credentials are never stored in source. Live HTML captures are temporary private diagnostic files and are not committed as fixtures.

## AI agents (MCP)

Each user can connect their own AI agent (Claude, ChatGPT, Cursor, Claude Code or any other MCP client) under **Settings → AI agents**. Creating a token shows, once:

- a connector URL with the token in it, `https://<project>.supabase.co/functions/v1/portfolio-api/mcp/ptk_…?forceFunctionRegion=<region>`, for apps that accept only a server URL;
- the server URL `…/portfolio-api/mcp` and the token, for clients that send `Authorization: Bearer ptk_…` (preferred where supported: a URL can end up in logs), with a ready Claude Code command and JSON config.

A token is **Read and edit** or **Read only**, up to 10 per user. Only its SHA-256 hash is stored; revoking deletes it and the agent loses access at once, as it does when the owner's profile is deactivated. Tokens cannot manage tokens, issue invitations or restore backups.

With `PUBLIC_SUPABASE_REGION` set to the database's region, the web app and these URLs run the function next to the database. Without it the function runs near the caller and each of its database calls crosses to the database's region: from Bangkok to `eu-west-1`, a save took 5–13 s instead of 1–2 s.

The endpoint speaks MCP over Streamable HTTP, statelessly, in both protocol eras: 2026-07-28 (per-request `_meta`, `server/discover`) and the `initialize` handshake of 2025-03-26 through 2025-11-25. Tools: `get_portfolio`, `get_history`, `find_instruments`, `export_portfolio` (read), and `save_account`, `archive_account`, `save_position`, `close_position`, `confirm_positions`, `refresh_prices`, `update_settings`, `import_positions_csv` (edit). Changes run the same server actions as the web app, with the same validation, snapshots and version checks; tools take only the fields that change. Apply `20261114120000_agent_tokens.sql` before deploying the API that serves it.

## Operating limits and recovery

Initial caps are 10 activated users, plus up to 10 wallets with DeBank sync enabled and 200 open manual positions per user. Manual, paused and archived wallets do not use a DeBank sync slot. Browser execution is serialized with a daily application budget; this budget does not measure unrelated consumers of the same Cloudflare account. The operator view reports measured database usage and warnings. Unlimited multi-year detailed history is not promised by the free tier.

No import changes global quotes. JSON restore remaps ownership/IDs and requires an empty target. CSV adds selected validated positions only. Conflicting edits are rejected; retry with freshly loaded data instead of overwriting another device's work. Unknown provider values remain unknown, and failed imports/refreshes retain previous observations.

## Code map

`src/lib/domain` contains calculations, identity, validation and transfer formats; `src/lib/shared/operations.ts` owns pure mutations; `src/lib/server` contains authenticated orchestration and provider adapters; `src/lib/client` owns session state; `supabase/migrations` owns transactional persistence and RLS. `docs/` keeps the original specification and the hosted Supabase, Cloudflare, database and integration reports; completed implementation plans live in Git history.
