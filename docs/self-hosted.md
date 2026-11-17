# Self-host Portfolio Tracker with Docker Compose

Each Compose project has its own PostgreSQL volume, Supabase Auth, PostgREST, API, scheduler and web UI. The API runs the same handler as the hosted Supabase Edge Function in a Deno container. The stack omits Supabase Studio, Storage and Realtime, which Portfolio Tracker does not use.

## First start

On the server, check out this release and install Docker Engine with Compose v2, plus Python 3 for secret generation. From the repository root:

```sh
./deploy/init-env.sh https://portfolio.example.com 8080
docker compose up -d --build
docker compose ps -a
docker compose logs --tail 10 migrate scheduler
```

Replace the HTTPS origin with the address people will actually use. Point your host's HTTPS reverse proxy at `127.0.0.1:8080`. For example, a Caddy site block on the same host is:

```caddyfile
portfolio.example.com {
    reverse_proxy 127.0.0.1:8080
}
```

Keep proxy access logs disabled for this site or redact OAuth query parameters and token-bearing MCP paths. Only the web gateway is published, on loopback. PostgreSQL, PostgREST and the admin Auth API stay on the Compose network. For access on the same computer without HTTPS, use `./deploy/init-env.sh`, then open `http://localhost:8080`. The scheduler calls the private API every five minutes. Its log should show HTTP 200, and the one-shot `migrate` container should show exit code 0.

Compose generates scoped volume names from the project name. For multiple copies on separate machines, run the same commands on each machine with a fresh `.env` and its own origin. To run two copies on the same machine, use separate checkouts, ports and a distinct `COMPOSE_PROJECT_NAME` in each `.env`. If the host needs data on a dedicated drive, place Docker's data directory on that mounted disk or override the database volume with a bind mount there before the first start. The database directory must persist across reboots.

## Accounts

Create the first account from an interactive terminal on the Docker host. The password is read without echo and passed to Supabase Auth over stdin.

```sh
./deploy/user.sh create you@example.com
./deploy/user.sh bootstrap USER_UUID
```

Use the UUID printed by the create command. Sign in with that email and password. For another user, create their Auth account, issue an invitation from Settings, and have them open the invitation link and sign in to activate their workspace. Reset a local account's password with `./deploy/user.sh password USER_UUID`.

Google is optional. Set `GOOGLE_ENABLED=true`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` and `DISABLE_SIGNUP=false` in `.env` to allow first-time Google identities. Configure `https://portfolio.example.com/auth/v1/callback` as the Google OAuth redirect URI. Application invitations are still required, and the gateway keeps the public email signup route closed. Rebuild the web image with `docker compose up -d --build` when you change the origin or Google availability. For a Google-only first operator, sign in first, look up that user's exact UUID in `auth.users` using the database console, then run the bootstrap command.

If you use the existing hosted deployment, email/password UI is opt-in through `PUBLIC_PASSWORD_SIGN_IN=true`. Enable Supabase email authentication, provision confirmed accounts through the Auth admin interface, and keep public email signup disabled if you want operator-provisioned accounts only. `PUBLIC_GOOGLE_SIGN_IN=false` hides the Google button.

## Updates and price sources

Before updating, take a [database backup](self-hosted-backup.md). Check out the new source and run `docker compose up -d --build`. Migrations apply in filename order and record their checksums. Changing the database image's major version requires a separate PostgreSQL upgrade or tested restore.

Yahoo Finance, DefiLlama and FX providers still need outbound internet. DeBank is optional and continues to use Cloudflare Browser Rendering. Enable it only after verifying the provider, with `DEBANK_IMPORT_VERIFIED=true`, `CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_BROWSER_TOKEN` in the server's `.env`.

On releases that include Bitcoin wallet tracking, set `BITCOIN_ESPLORA_URL` to use your own Esplora endpoint. On releases that include Binance balance sync, set `PORTFOLIO_BINANCE_OWNER_ID` to the account owner's Portfolio Tracker UUID and set `PORTFOLIO_BINANCE_API_KEY` and `PORTFOLIO_BINANCE_SECRET` to a read-only Binance HMAC key. Set these values in the server's private `.env`, then run `docker compose up -d api` to recreate the API container with the new settings.

See [backup, recovery and portfolio transfer](self-hosted-backup.md).
