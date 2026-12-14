# Portfolio Tracker

A private, single-user portfolio tracker that you host yourself. It is one small server (SvelteKit on Node) with a PostgreSQL database, started with Docker Compose. One password opens it from any of your devices, and they all show the same portfolio. To give someone else a portfolio, they run an instance of their own.

It tracks confirmed balances and observations. Per-position ROI is shown when an entry price is recorded; portfolio-level returns and tax accounting are not tracked. Stock and ETF quotes refresh hourly from Yahoo Finance or, for A2DAO holdings, from OwnIt. DefiLlama prices DeBank wallet tokens hourly.

Source: https://github.com/idealatom/portfolio-tracker (private).

## Run locally

Use Node 22.17 or newer.

```sh
npm ci
PUBLIC_DEMO_MODE=true npm run dev
```

This is the demo: an empty workspace that lives in the browser tab and needs no server or database. It is restricted to `localhost` and `127.0.0.1`, and uses the same mutation validation and decimal calculations as the server. For a realistic sample portfolio, run `node scripts/demo-seed.ts > demo.json` and store the file's contents as `sessionStorage['portfolio-demo']` in the demo tab, then reload.

Use a dedicated empty PostgreSQL database for the first start. The installer checks for existing objects in `public`, an `auth` schema and the cluster roles `anon`, `authenticated` and `service_role` before applying legacy migrations. Configure the connection in `.env`.

```sh
docker run -d --name portfolio-dev-db -e POSTGRES_PASSWORD=dev -p 127.0.0.1:5432:5432 postgres:17-alpine
printf 'DATABASE_URL=postgres://postgres:dev@127.0.0.1:5432/postgres\nPORTFOLIO_PASSWORD=a-long-development-password\n' > .env
npm run dev
```

The server applies the migrations in `db/migrations` when it starts. Without `DATABASE_URL` the API answers that it is not configured and only the demo works.

## Contributing

Work on a branch and run the checks locally before opening a pull request against `main`. Only the owner lands work on `main` and deploys. [`AGENTS.md`](AGENTS.md) describes the workflow for people and their AI agents: branches and worktrees, the checks to run, pull requests and releases.

## Verify

```sh
npm run check
npm test
npm run build
npx playwright install chromium firefox webkit
npm run test:e2e
```

Database tests apply the real migrations, with the server's own migration runner, to an isolated in-memory PostgreSQL. They never connect to a development or production database. Browser tests use the local demo.

## Application

- Accounts for banks, brokers, exchanges, public EVM wallets and watch-only Bitcoin wallets. The **Accounts** list puts the largest accounts first and shows each one's number of assets, value, share of the portfolio and when its balance was last synced or checked: a balance checked by hand more than a month ago (three months for private investments only) or a sync that failed or is overdue shows in amber. EVM and Bitcoin wallets work the same way: the address or account public key is set when the wallet is added and stays fixed, the balance either syncs (DeBank or a Bitcoin scan) or is kept by hand as positions or one net value, and any account can take its icon from a website. Wallets show their address or key, shortened in the list and in full in the account's card, each with a copy button. Click an account to open its card: one summary line, the same for every type, then the sync status, history and positions; the card and the **⋯** menu on each row sync, edit, archive, restore or permanently delete it. An account's balance source is **Manual** or the one sync its type can use (DeBank for EVM wallets, a Bitcoin scan for Bitcoin wallets, Binance for exchanges); there is no pause. Turning a synced account **Manual** hands its positions over to be edited by hand from where the sync left them, with whatever the source counted beyond its rows as one more position, so the account's value carries on; turning a sync on closes the positions kept by hand, and the form shows the portfolio before and after. Archiving offers **Undo**. Deleting removes its positions and balance observations; past portfolio totals keep their recorded values. Wallet addresses and Bitcoin account keys are unique per portfolio, including archived accounts. The app flags matching account names for review.
- Cash in ISO currencies, deposits, listed stocks/ETFs, private pre-IPO and venture investments, crypto and DeFi; separate balance and price timestamps.
- Decimal-string money and quantities, explicit liabilities, incomplete/stale valuation and mutually exclusive address totals/details.
- Historical observations, composition changes, category/account views and value change without claiming ROI.
- Private manual instrument metadata including exchange, quote currency, chain and full checksum contract address.
- Shared FX, conservative DeBank parsing, bounded background refresh, persisted quota/lease controls and failure retention.
- One password for the instance, a session cookie per browser, and personal access tokens for AI agents.
- JSON backup/validated empty-portfolio restore and CSV export/selected-row append after preview.

Manually added stocks and ETFs use Yahoo Finance quotes. DeBank wallets report what is held (tokens, networks, contracts, amounts, DeFi breakdowns); each token is then priced from the free DefiLlama coins API by chain and contract address, so the same token has one price in every wallet. See [DeBank amounts, market prices](#debank-amounts-market-prices). Manual prices are fully supported. Cash never accepts a private FX override. DeBank wallets sync only when the server has a browser to read DeBank with: see [The browser for DeBank](#the-browser-for-debank).

The verified-instrument selector shows the instruments that the price sources have supplied so far. There is no fabricated catalog or price-feed seed: an instrument appears once a source has priced it. Until then you can enter manual instrument metadata. Metadata availability alone does not imply an automatic quote. Instruments that came with a restored backup stay with the portfolio and never become market quotes.

## A2DAO / OwnIt

Open **Accounts**, edit the existing A2DAO account or add a new one, and select **OwnIt sync**. Enter your OwnIt email, click **Send magic link**, copy the sign-in link from the email without opening it, and paste it into that form within ten minutes. Save the account. Repeat when the session expires, after restoring JSON or after changing the instance password.

The server signs in directly with OwnIt and reads the investment history and available USD balance. No browser or LLM is involved in the sync. The tracker encrypts the session with the instance password and excludes it from JSON exports and agent responses. Treat it as access to the OwnIt account. Switching to **Manual** or deleting the account removes the stored session.

The upgrade removes stored Romanson credentials. Existing balances stay in the same account until the first successful OwnIt sync. Previous observations and snapshots keep their history. OwnIt positions start with their own IDs. A failed or incomplete portfolio read leaves the previous balances intact.

- **Holdings.** The tracker reads confirmed remaining allocations and available USD. It ignores pending orders and records payouts only when they reach the cash balance. Each holding uses its own share count after purchase fees and its reported remaining cost to calculate the average entry price. There is no trade ledger or combined return across different holdings.
- **Company data.** The tracker reads each open round’s logo and lock terms with your OwnIt session and verifies the opportunity ID. An explicit lock in months starts on the listing date. Before listing the shares are shown as locked without an unlock date. Missing or conflicting terms leave availability unknown.
- **Prices.** The tracker checks positions when you connect, on demand and roughly hourly. Listed deals use OwnIt’s USD quote and market timestamp. Public quotes refresh independently of login. A listed position without a quote stays unvalued while synced. A failed refresh reports the ticker and keeps the last quote with its original timestamp. Before listing, the tracker shows the allocated amount without a return. Switching to Manual applies the usual manual rules, including entry price for a missing market quote. The form shows the portfolio total before and after the switch. Quote history starts when the tracker records the first price.

## DeBank amounts, market prices

A DeBank sync (daily, or **Sync DeBank**) records amounts only. To stop checking a wallet, switch its balance source to **Manual**: its holdings stay, now edited by hand, and tokens with a market price keep it. Every token row and every DeFi row with a token amount (supplied, borrowed, staked) is valued as amount × the latest DefiLlama price for that token on that network; a borrowed amount counts as debt. Prices refresh hourly, and a sync fetches fresh prices for the wallet it reads.

- **Shared instruments.** A priced token becomes the shared instrument `defillama:<chain id>:<contract | native>`. Native coins use DefiLlama's CoinGecko key (ETH on L2s as `coingecko:ethereum`, HYPE as `coingecko:hyperliquid`).
- **Price checks.** When assigning a market price to a DeBank holding, the tracker keeps the DeBank value if DefiLlama has no price, confidence is below 0.9, or the two values differ by more than 20% on a holding worth at least $25. A mismatch appears on the wallet as `price mismatch`. Once a token uses market prices, the check warns without overriding the market price, including during a full wallet sync. Each new quote is checked across wallets only when both the quote and the DeBank balance are less than one hour old. A warning survives balance updates and JSON restores until a fresh comparison agrees within 20% or DeBank’s rounding precision, even if the balance has fallen below $25. Net DeFi positions without a token breakdown keep DeBank's value.
- **Wallet total.** DeBank wallets are valued by the sum of their positions. A position missing from the latest sync is closed. What DeBank's total counts beyond its listed rows stays as the wallet remainder at DeBank's value until the next sync: **Other tokens** within the rounding tolerance, **Not itemized** (with a warning) beyond it.
- **Availability.** Wallet tokens are available; DeFi rows that DeBank labels Locked or Vesting are locked without a date.
- **Change column.** Every stored market quote (crypto and stocks) adds an hourly point to `price_history`. Each newly held instrument also loads its recent history once: DefiLlama tokens 30 days every four hours plus the last 7 days hourly, Yahoo tickers about a month of hourly bars. Market-priced positions compare against that history, a foreign-currency quote converted at today's rate so the change is the asset's own price move; other positions compare saved daily snapshots, using one price per asset. Points older than 35 days thin to one per day. The column loads its history with one `position_history` request, started alongside the portfolio and shared by every view for ten minutes: the daily detailed snapshots of the period with only the fields that price a holding (about 0.3 MB for 30 days instead of 2.7 MB), plus market prices.

The DefiLlama terms grant a personal, non-commercial licence and prohibit republishing its data without permission. Whoever runs an instance uses that data under those terms, for their own portfolio.

## Entry price, exit commissions and availability

Use **Private investments** for unlisted pre-IPO, venture and other private holdings. A name and manual total value are enough when the share count and entry price are unknown. After listing, choose **Stocks** and a verified ticker to use the existing automatic quote refresh. Entry price, general commission and profit commission are optional position fields shared across manually recorded assets with a quantity. Blank commissions mean zero. Entry price and currency remain separate from the quote; each position keeps its own terms.

Held Yahoo stock/ETF quotes, OwnIt quotes, DefiLlama crypto prices and shared FX rates refresh once per clock hour, together, in the five-minute dispatcher's first run after hh:00. **Refresh prices** requests held prices older than a minute and loads missing history within the request time budget. Up to four history requests run in parallel. Failed and empty series become eligible for another attempt after 55 minutes. DeBank wallets remain on a separate 24-hour automatic interval. Fetch time records a successful request; the actual market/source timestamp may be older when the market is closed or the source publishes daily rates.

Select % or the entry currency next to **General commission**. Switching units clears the amount. A percentage applies to invested capital at exit. For a percentage, the profit commission applies to the positive gross gain. For a fixed amount, proceeds cover that amount first, up to the sale value. The profit commission applies to any gain left after that deduction.

Manually added market positions without quotes use the recorded entry price. A failed refresh retains an existing quote. Missing required FX leaves the value unknown. Details show the invested amount, gross value, commissions, net proceeds and net profit/loss. The asset list shows ROI for positions with an entry price: net profit divided by invested capital, in the entry currency, after exit commissions. It excludes payouts and realized gains; missing inputs show an unavailable ROI.

Manual positions of every asset type support **Available**, **Locked until a date**, and **Locked — date unknown**. Newly selected unlock dates start at midnight UTC; ordinary edits preserve the exact timestamp of an imported lock. The displayed status updates automatically. Locked assets remain in net worth. Source-managed DeBank positions retain their existing read-only editing rules.

Overview includes an availability chart and a list of locked holdings, sorted by unlock date with days remaining. Undated locks remain in the list as unknown-date locks. The chart uses independent positive asset balances, excludes liabilities, and labels account totals without lock details as **Unknown availability**. Asset lists show padlock icons and support combined asset-type and availability filters. Every column of the asset table sorts, the asset name too. The gear beside the table chooses which columns show (Asset and Value always do); the choice is saved in the browser and applies to the overview, the Assets page and account dialogs. An outdated market price or DeBank amount shows as a clock beside that figure, with the reason in its tooltip, or beside the value when that column is hidden.

Accounts and manual positions can name a **Jurisdiction**: a country, or **Decentralized** for self-custody. A position takes its own, else its account's; an account without one counts as Decentralized when it is an EVM or Bitcoin wallet and as Unspecified otherwise. Overview shows the split **By jurisdiction**, and the asset list filters and groups by it.

JSON and CSV transfers retain private investment types, entry prices, commissions, availability and jurisdictions. CSV accepts existing headers and adds optional `asset_name`, `entry_price`, `fee_percent` or `fee_amount`, `profit_fee_percent`, `locked`, `unlock_at`, `withdrawal_restriction`, `jurisdiction`, `price_reminder`, `kind`, `quote_unit_factor`, `provider`, `provider_id` and `native` columns. Import into an active manual account to keep appended positions separate from synchronized balances. For privately entered stocks and funds priced per unit without a `quote_unit_factor`, the preview shows the total at ×1. Confirm the scale and explicitly select those rows, or add the correct factor to the CSV.

## Connect a Binance account

In the self-hosted app, open **Accounts**, add or edit an **Exchange**, and choose **Binance sync**. Enter that Binance account’s read-only HMAC API key and secret. Create a separate exchange entry for each Binance account. For an existing exchange entry, close its open manual positions before enabling sync to avoid counting the same holdings twice.

Open the account and choose **Sync Binance**, or use **Sync Binance** in the row's **⋯** menu, to fetch Spot, Funding and Simple Earn Flexible and Locked balances. The scheduler checks active connections in turn. An automatic check is due an hour after the last attempt. Switching the account to **Manual** keeps its balances, now edited by hand, keeps pricing them and deletes its stored API key. Archive an account to remove its holdings from the current portfolio and keep the history. To rotate a key, edit the exchange and enter the new pair for the same Binance account.

Crypto prices use Binance’s active Spot pairs and a USDT/USD reference price from DefiLlama. Fiat balances use the shared exchange rates. Assets without a supported price keep their quantities.

Keys are stored in the server’s private PostgreSQL database. Keep full database dumps private. A portable JSON export includes accounts, balances and history. Enter the keys again in each account after restoring from JSON.

## Track a Bitcoin wallet

Choose **Accounts → Add account**, select **Bitcoin wallet** and paste a Bitcoin mainnet account public key. A `ypub` selects Nested SegWit (addresses starting with `3`); a `zpub` selects Native SegWit (`bc1q`). An `xpub` in Automatic mode checks Legacy (`1`), Nested SegWit and Native SegWit. You can select a known format for an `xpub`. If a converted `ypub` or `zpub` carries its original `xpub` checksum, the tracker verifies it against the original version bytes and accepts it with the selected address format.

The sync checks both receive and change addresses under the account key. It stops after 20 consecutive addresses without confirmed activity per format and branch, with a safety cap of 200 addresses per branch. A wallet with a longer unused gap, another account key, multisig or Taproot is outside this scan. Account details show formats with confirmed transaction history, including formats whose balance has already been spent. A wallet's key and address format can't be changed after it is added, since its balances and history belong to that key: add a new Bitcoin wallet for another key and archive the old one.

Choose **Manual** as the balance source instead to keep the balance by hand, as positions or one net value; the key is then never sent to the explorer, and you can switch to **Bitcoin sync** later. **Sync Bitcoin** checks the wallet now. The existing dispatcher checks due wallets daily, and DefiLlama quotes revalue BTC hourly. Bitcoin contributes one position per account, using the exact confirmed amount within the scanned range. An unsuccessful or incomplete scan keeps the previous balance. Before the first successful scan its balance is unknown.

The account key stays in your portfolio and its JSON backups. The server derives addresses and queries the [Esplora address API](https://github.com/Blockstream/esplora/blob/master/API.md#get-addressaddress) at Blockstream. Set `BITCOIN_ESPLORA_URL` to the base URL of your own mainnet Esplora instance to query that instead.

## Backfill wallet history

On Overview, **Backfill all wallets** collects the available history for each active DeBank and Bitcoin account. For one wallet open its chart and choose **Backfill history**. Leave the UTC start date empty to scan as far back as the providers allow. **Preview history** starts a background scan. Check each network's first date, asset and observation counts, sources and warnings before choosing **Apply history**. An unfinished scan can be cancelled. A restart resumes unfinished networks after their six-minute leases expire. **Undo backfill** rolls back the last applied change.

Select **ALL** or a custom range on the portfolio, crypto or wallet chart. **Reconstructed** shows known amounts only, with a dotted line for partial data. Hover or tap for balances, historical USD prices and sources. **Recorded** returns to saved observations. The view adds a wallet only before its first observation and skips accounts already valued in the snapshot. The chart uses closing balances per block, so a transfer between tracked wallets moves the same units once. Fees reduce the sending balance. Reconstructed points are excluded from return calculations and never update positions or snapshots.

- Bitcoin uses the configured [Esplora](https://github.com/Blockstream/esplora/blob/master/API.md) service. It receives derived receiving and change addresses. The extended key stays on the server. The scanner reconciles confirmed inputs and outputs with address totals and rejects incomplete scans or a changing tip. The limit is 3,000 address transaction hits and 1,000 balance points.
- EVM discovery uses Blockscout native balance history and ERC-20 transfers on Ethereum, Optimism, Base, Arbitrum and Polygon where available. Historical token balances use archive RPC calls at the transfer blocks, including contracts sold before the first sync. The scanner checks up to 100 pages per feed. Discovery can miss delisted tokens, rebases without transfers, or tokens lacking market metadata. DeFi, debt and LP positions are outside this reconstruction. Protocol detection uses portfolio metadata and common receipt token names and may miss unfamiliar wrappers.
- When an index is unavailable, including on BNB Chain, Avalanche, Gnosis and Scroll, the scanner tries individual archive blocks for known direct assets. It checks the previous week and selected earlier dates up to five years ago. Those observations apply only to their sampled dates. Public explorers and RPC services receive wallet addresses. No paid key is required.
- [DefiLlama](https://api-docs.defillama.com/) supplies USD prices at changes and UTC day ends. Quotes must be positive and at most four hours before the requested pricing time. A chart point can use the last available valuation for less than a day. Missing prices leave the amount unvalued. Missing networks and unavailable dates never imply a confirmed zero.

The session-only API actions are `wallet_backfill_start` (optional `accountId` and `from`), `wallet_backfill_status` (progress and preview), `wallet_backfill_apply`, `wallet_backfill_cancel`, `wallet_backfill_undo` (each takes `run`) and `wallet_backfill_read` (active series). The JSON backup includes applied balances and prices under `walletHistory`. Pending work and undo state stay in the database. The demo uses synthetic history.

## Self-host with Docker Compose

You need a machine with Docker and Compose v2.

```sh
cp .env.example .env
# In .env, set PORTFOLIO_PASSWORD (12 characters or more), POSTGRES_PASSWORD and APP_ORIGIN.
docker compose up -d --build
```

Open the address in `APP_ORIGIN` (by default http://localhost:3000) and sign in with the password. Three containers run:

- `db`: PostgreSQL 17, with its data in the `portfolio-db` volume. Only the app connects to it.
- `app`: the server. It serves the pages, the API and the MCP endpoint, applies new database migrations when it starts, and refreshes prices and wallets on a five-minute schedule.
- `browser`: a headless Chrome that reads DeBank wallet pages. See [The browser for DeBank](#the-browser-for-debank).

`GET /healthz` returns 204 when the app can query PostgreSQL and 503 when the database is unavailable or unconfigured.

### Reach it from your other devices

The app is published on `127.0.0.1` only. To open it from a phone or another computer:

- Put it behind HTTPS: a reverse proxy on the same machine (Caddy, Traefik, nginx) that forwards your domain to `127.0.0.1:3000`. A platform such as Coolify does this for a Compose project and manages the certificate: give the `app` service your domain and port 3000.
- Set `APP_ORIGIN` to exactly the address you open, for example `https://portfolio.example.com`, and run `docker compose up -d` again. The server refuses requests from any other origin, and marks its session cookie secure when the address is HTTPS.
- Have your trusted reverse proxy overwrite `X-Real-IP` with the client's IP address and set `ADDRESS_HEADER=X-Real-IP` in `.env`. Keep the app reachable only through that proxy so clients cannot supply this header themselves. With no address header configured, the app uses the peer address of the connection.
- For a private network such as Tailscale or WireGuard, use an HTTPS proxy reachable only on that network.

### The password and sessions

- `PORTFOLIO_PASSWORD` is the only way in from a browser. There are no user accounts, sign-ups or invitations.
- After sign-in the browser holds a session cookie that scripts cannot read. Each device's session lasts 90 days from sign-in.
- Five wrong passwords from the same client address pause sign-in from that address for 30 seconds. Further failures double the pause, up to 15 minutes.
- **Settings → Sign out everywhere** ends every session. Changing `PORTFOLIO_PASSWORD` and restarting the app does the same.
- AI agents do not use the password: see [AI agents (MCP)](#ai-agents-mcp).

### Update

```sh
git pull
docker compose up -d --build
```

Back up first. New files in `db/migrations` are applied when the app starts, each in a transaction with its ledger row, so an interrupted update can run again. A migration file that changed after it was applied stops the server instead of leaving the schema in an unknown state.

### Back up and restore

Take a dump of the database, including agent tokens and price history, from the directory of the running instance. Keep its configuration with the dump because browser sessions are tied to the password.

```sh
umask 077
mkdir -p "$HOME/Backups/portfolio-tracker"
backup_dir=$(mktemp -d "$HOME/Backups/portfolio-tracker/backup.XXXXXX")
docker compose exec -T db pg_dump -U portfolio -d portfolio --format=custom > "$backup_dir/portfolio.dump.partial" &&
  mv "$backup_dir/portfolio.dump.partial" "$backup_dir/portfolio.dump" &&
  install -m 600 .env "$backup_dir/instance.env"
```

Keep a private copy of both files off the host. Test the dump in a separate Compose project. On the same Docker host, another checkout still uses the original project name unless you pass `-p`. Use a new project name and an unused local port, and set `backup_dir` to the saved directory if restoring in a new shell.

```sh
(
  set -eu
  restore_project="portfolio-restore-$(date -u +%Y%m%dt%H%M%Sz)"
  restore_port=3001
  restore() {
    APP_ORIGIN="http://127.0.0.1:$restore_port" PORTFOLIO_PORT="$restore_port" ADDRESS_HEADER= \
      docker compose -p "$restore_project" --env-file "$backup_dir/instance.env" "$@"
  }

  test -s "$backup_dir/portfolio.dump"
  containers=$(restore ps --all --quiet)
  volumes=$(docker volume ls --quiet --filter "name=$restore_project")
  test -z "$containers$volumes"
  restore up -d --wait db
  volume=$(docker inspect --format '{{range .Mounts}}{{if eq .Destination "/var/lib/postgresql/data"}}{{.Name}}{{end}}{{end}}' "$(restore ps -q db)")
  test "$volume" = "${restore_project}_portfolio-db"
  tables=$(restore exec -T db psql -XAt -v ON_ERROR_STOP=1 -U portfolio -d portfolio \
    -c "select count(*) from pg_tables where schemaname='public'")
  test "$tables" = 0
  printf 'Restoring into project %s, volume %s\n' "$restore_project" "$volume"
  restore exec -T db pg_restore -U portfolio -d portfolio --exit-on-error --single-transaction < "$backup_dir/portfolio.dump"
  restore up -d --build --wait
  printf 'Open http://127.0.0.1:%s\n' "$restore_port"
)
```

Sign in to the restored instance and check the accounts, balances and history against the original before switching traffic. Keep the original volume and the backup until you have verified the new instance.

**Settings → Backup & import → Download JSON** saves the portfolio and its history as one file, which another instance restores from the same screen. It carries no agent tokens and no market price history; the server loads recent price history again by itself.

### Move a portfolio from the earlier hosted version

1. In the hosted app, open **Settings → Backup & import → Download JSON**.
2. Start your own instance and sign in. Its portfolio is empty.
3. Under **Settings → Backup & import**, choose the file, preview it and confirm. A fresh portfolio can accept a backup even if opening it or running the scheduler has recorded an empty snapshot. Existing accounts, positions or other saved history block the restore.
4. Create new tokens under **Settings → AI agents** and reconnect your agents to the new address. The old tokens stay with the hosted instance.

## The browser for DeBank

DeBank has no free API for a wallet's holdings, so the server opens the wallet's DeBank page in a real browser and reads what it shows. `DEBANK_RENDERER` chooses the browser:

| `DEBANK_RENDERER` | Browser | Limits |
|---|---|---|
| unset or `chrome` | The Chrome that runs next to the app, at `BROWSER_URL` (in Compose: `http://browser:9222`) | None of its own: any number of wallets may sync |
| `cloudflare` | Cloudflare Browser Rendering, with `CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_BROWSER_TOKEN` | Ten syncing wallets and 420 browser seconds a day, within the free plan's ten minutes |
| `off` | None | Wallets are confirmed by hand |

When `DEBANK_RENDERER` is unset, the server uses its own Chrome if `BROWSER_URL` is set, then Cloudflare if its credentials are, and otherwise syncs no wallets. **Settings → Server** shows which browser is in use and how much browser time today's syncs took.

- Each wallet is read automatically once a day, one wallet per scheduled run, and at any time with **Sync DeBank**. A read takes about 20 seconds.
- The app accepts a page only when DeBank reports its data as less than five minutes old. DeBank refreshes a profile when it is opened after a while, so the daily read gets fresh data. A profile opened again within a few minutes still shows its earlier data: the sync then reports stale source data and keeps the previous balances.
- The server's own Chrome opens each page in a browser context of its own and discards it. Compose limits the container to 1.5 GB of memory. Nothing of it is published outside the Compose network.
- If DeBank turns away your server's address, switch to Cloudflare with the settings above. If more than ten wallets have sync enabled, Cloudflare takes the first ten in a fixed order. Switch a wallet in that group to **Manual** to free a slot for another.
- Without EVM wallets the `browser` service sits idle. Remove it from `compose.yaml`, or set `DEBANK_RENDERER=off`, to do without it.

## AI agents (MCP)

Connect your AI agent (Claude, ChatGPT, Cursor, Claude Code or any other MCP client) under **Settings → AI agents**. Creating a token shows, once:

- a connector URL with the token in it, `https://<your address>/mcp/ptk_…`, for apps that accept only a server URL;
- the server URL `https://<your address>/mcp` and the token, for clients that send `Authorization: Bearer ptk_…` (preferred where supported: a URL can end up in logs), with a ready Claude Code command and JSON config.

A token is **Read and edit** or **Read only**, up to 10 at a time. Only its SHA-256 hash is stored; revoking deletes it and the agent loses access at once. Tokens cannot manage tokens, end sessions or restore backups. An agent that runs outside your network, such as a chat app's connector, has to be able to reach the address: the MCP endpoint needs the instance to be on the internet, behind HTTPS.

The endpoint speaks MCP over Streamable HTTP, statelessly, in both protocol eras: 2026-07-28 (per-request `_meta`, `server/discover`) and the `initialize` handshake of 2025-03-26 through 2025-11-25. Tools: `get_portfolio`, `get_history`, `find_instruments`, `export_portfolio` (read), and `save_account`, `archive_account`, `delete_account`, `save_position`, `close_position`, `confirm_positions`, `refresh_prices`, `update_settings`, `import_positions_csv` (edit). Changes run the same server actions as the web app, with the same validation, snapshots and version checks; tools take only the fields that change. For `delete_account`, pass the top-level `version` reviewed by the user in `get_portfolio` as `expectedVersion`. After a conflict, read the portfolio and ask the user to confirm again. Apply `20261114120000_agent_tokens.sql` before deploying the API that serves it.

## Operating limits and recovery

A portfolio holds up to 200 open manual positions, 10 active Bitcoin wallets and 10 agent tokens. How many wallets sync with DeBank depends on the browser that reads it: see [The browser for DeBank](#the-browser-for-debank). Manual and archived wallets never count. Browser reads run one at a time. History grows with the database on your own disk, and **Settings → Server** shows its size.

No import changes market quotes. JSON restore remaps record IDs and requires an empty target. If an older backup links a moved manual holding to a missing or previous account balance, the preview reports how many obsolete links the restore will remove. Amounts and history stay intact. CSV adds selected validated positions only. Conflicting edits are rejected; retry with freshly loaded data instead of overwriting another device's work. Unknown provider values remain unknown, and failed imports/refreshes retain previous observations.

## Code map

`src/lib/domain` contains calculations, identity, validation, record factories and transfer formats; `src/lib/shared/operations.ts` owns pure mutations; `src/lib/server` contains the request handler and its action table (`api.ts`), the database layer and migration runner (`database.ts`), the process start-up and schedule (`runtime.ts`), the refresh run (`refresh.ts`), one module per source (`debank.ts`, `binance.ts`, `bitcoin.ts`, `stocks.ts`, `prices.ts`) on top of one JSON fetcher (`http.ts`), and the browser that reads DeBank (`renderer.ts`); `src/lib/client` owns the browser's state and the demo's in-tab server (`demo.ts`); `db/migrations` owns transactional persistence. The original specification and the reports from the earlier hosted version are in Git history; so are completed implementation plans.
