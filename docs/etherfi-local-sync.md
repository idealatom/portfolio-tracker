# Sync ether.fi Cash in a local tracker

The optional local worker uses an ether.fi OAuth session managed by the Codex
CLI and an authorized stdio MCP connection to the tracker. It requires Python
3 on macOS or Linux and a running tracker. The worker reads balances and
holdings only. Authorize the balances, holdings and vault address permission
on ether.fi when running `codex mcp add etherfi --url https://mcp.ether.fi/mcp`
or renewing with `codex mcp login etherfi`.

Use the UUID of the existing tracker account and the command that starts your
authorized tracker stdio MCP server. Example for a local MCP bridge:

```sh
python3 scripts/sync-etherfi.py --account ACCOUNT_UUID --preview \
  --tracker-command /usr/bin/python3 /absolute/path/to/local-mcp-bridge.py
```

Check that the preview matches the expected account and holdings. To sync,
replace `--preview` with `--vault-digest DIGEST_FROM_PREVIEW`. The worker
checks that the currently authorized ether.fi vault matches this digest on
each run. Use absolute paths for Python, the script, the bridge, and the
optional `--codex` argument when scheduling it through launchd or a systemd
user timer. Run the worker as the user who authorized both connections.
OAuth credentials remain with Codex. The tracker bridge should retrieve its
credential from secure storage.

The first sync adopts positions from the initial ether.fi snapshot by symbol
if each match is unambiguous. On subsequent runs the worker matches by vault,
chain and symbol and updates the same position IDs. Unrelated positions are
left alone. Missing previously linked holdings get zero value only after an
apparently complete, reconciled snapshot. Partial responses and mismatched
vaults fail before any writes. After a tracker write fails, the next run
reconciles against recorded positions again.

An expired ether.fi grant requires a new passkey approval. The ETF, token,
or vault quantities supplied by ether.fi are recorded as reported. When
ether.fi reports a USD value only, the worker records a USD-valued position.

## Screenshots

The Assets view shows the positions under the existing ether.fi Cash account.
This screenshot uses sample balances in the tracker demo.

![ether.fi Cash positions in the demo Assets view](images/etherfi-demo-assets.jpg)

The hourly macOS worker writes a success line after verifying the updated
positions. This rendering shows output from a successful run with the USD
balance redacted.

![Successful ether.fi worker output with the balance redacted](images/etherfi-sync-run.jpg)
