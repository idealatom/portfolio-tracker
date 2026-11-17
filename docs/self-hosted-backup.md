# Back up, restore and transfer a portfolio

Use a PostgreSQL dump to recover a complete Compose instance, including users, invitations, history and agent token records. Use the app's JSON export to copy one portfolio to another instance or to move from hosted Supabase.

## Back up a Compose instance

From the repository root, write the dump to a private directory outside the checkout. This database snapshot covers the Auth tables, portfolio data and migration ledger in one consistent read.

```sh
umask 077
backup=$(mktemp -d "$HOME/portfolio-backup.XXXXXXXX")
git rev-parse HEAD > "$backup/release.txt"
cp .env "$backup/compose.env"
docker compose exec -T db pg_dump -U supabase_admin -d postgres \
  --format=custom --schema=auth --schema=public --schema=portfolio_deploy \
  > "$backup/portfolio.dump" &&
docker compose exec -T db pg_restore --list < "$backup/portfolio.dump" > "$backup/archive.txt"
```

Keep only successful backups as recovery candidates and store an encrypted copy off the Docker host. The dump contains personal data and password hashes. The protected environment file contains keys and provider credentials. The archive listing tests readability of the table of contents. A restore to an isolated instance verifies the data.

## Recover onto a fresh Compose project

Use a separate checkout of the saved release, a new Compose project name and an unused port. Prepare its `.env` from the protected backup and adjust the origin and port. Use an isolated restore target even when recovering onto the original machine. This leaves the source volumes available. If you change the origin, update the HTTPS proxy and any Google callback registration to match.

Start the database, initialize the baseline schemas and stop Auth before loading the dump:

```sh
export COMPOSE_PROJECT_NAME=portfolio-recovery
docker compose up -d migrate
docker compose wait migrate
docker compose stop auth
docker compose exec -T db psql -XAt -U supabase_admin -d postgres \
  -c 'select (select count(*) from auth.users), (select count(*) from public.accounts);'
```

Proceed only if the last command prints `0|0` and the destination is the new recovery project. Set `backup` to the private backup directory. The restore replaces the three backed-up schemas in one transaction.

```sh
docker compose exec -T db pg_restore -U supabase_admin -d postgres \
  --clean --if-exists --single-transaction --exit-on-error < "$backup/portfolio.dump"
docker compose up -d --build
```

After startup, sign in, compare account and position counts, spot-check historical entries and verify scheduler HTTP 200. Only switch your regular address to the recovered project after checking it. Keep the original volume and backup until recovery is verified.

## Copy an existing portfolio without changing the source

1. At the source, open **Settings → Backup & import → Download JSON**. Save an untouched copy of the export in private storage. Record the source account and position counts and a few historical dates to compare.
2. Start a destination release that understands the source account and position types, including Bitcoin and Binance if present in the export. Sign in to a fresh, empty portfolio. Under **Settings → Backup & import**, select the source JSON file. Preview it and confirm that validation succeeds and the account, position and snapshot counts are as expected.
3. Confirm the import once. Check account names, balances, positions and snapshots against the source. The destination assigns its own ownership and record IDs. Live quotes may differ as providers refresh them.
4. Take a database backup of the new instance once verified. Keep the original account and JSON export. If you need another independent instance, repeat the import there from the same preserved file.

JSON transfers portfolio records. Login credentials, invitations, MCP access tokens and provider credentials stay on the source instance. Create the new login and issue any new MCP tokens on the destination. If an export exceeds the app's 64 MiB limit or preview reports an incompatibility, leave the source and destination in place and resolve the issue before retrying.
