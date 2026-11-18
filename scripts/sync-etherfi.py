#!/usr/bin/env python3
"""Synchronize one tracker account using Codex-managed ether.fi OAuth."""
import argparse
import fcntl
import hashlib
import json
import os
import re
import signal
import subprocess
import sys
from decimal import Decimal, getcontext
from pathlib import Path


COINS = {"USDT": "tether", "USDC": "usd-coin", "ETHFI": "ether-fi", "WETH": "weth"}
MARKER = "ether.fi sync: "
getcontext().prec = 80


class JsonRpc:
    def __init__(self, command):
        self.process = subprocess.Popen(
            command, stdin=subprocess.PIPE,
            stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True,
        )
        self.seq = 0

    def send(self, message):
        self.process.stdin.write(json.dumps({"jsonrpc": "2.0", **message}) + "\n")
        self.process.stdin.flush()

    def request(self, method, params):
        self.seq += 1
        self.send({"id": self.seq, "method": method, "params": params})
        for line in self.process.stdout:
            result = json.loads(line)
            if result.get("id") == self.seq:
                if "error" in result:
                    raise ValueError(f"{method} failed ({result['error'].get('code')})")
                return result["result"]
        raise ValueError("MCP process disconnected")

    def tool(self, method, params, label):
        try:
            result = self.request(method, params)
        except ValueError as error:
            raise ValueError(f"{label}: {error}") from None
        if result.get("isError"):
            raise ValueError(f"{label} failed; check connection and permissions")
        return result.get("structuredContent") or json.loads(result["content"][0]["text"])

    def close(self):
        if self.process.poll() is None:
            self.process.terminate()
            try:
                self.process.wait(timeout=5)
            except subprocess.TimeoutExpired:
                self.process.kill()
                self.process.wait()


def make_plan(holdings, positions):
    by_key = {}
    legacy = {}
    for position in positions:
        note = position.get("note", "")
        if note.startswith(MARKER):
            key = note.splitlines()[0][len(MARKER):]
            if key in by_key:
                raise ValueError("Multiple tracker positions have the same ether.fi key")
            by_key[key] = position
        elif note.startswith("ether.fi Cash ·"):
            match = re.search(r"\(([^()]+)\)$", position["name"])
            if match:
                legacy.setdefault(match[1], []).append(position)

    seen = set()
    used_ids = set()
    plan = []
    for holding in holdings:
        symbol = holding["symbol"]
        key = f"{holding['vault']}:{holding['chainId']}:{symbol}"
        if key in seen or "\n" in key:
            raise ValueError("ether.fi returned an invalid or duplicate holding key")
        seen.add(key)
        old = by_key.get(key)
        if not old and symbol in legacy:
            matches = legacy[symbol]
            if len(matches) != 1 or matches[0]["id"] in used_ids or any(
                position.get("note", "").splitlines()[0].endswith(":" + symbol)
                for position in by_key.values()
            ):
                raise ValueError(f"Ambiguous legacy position for {symbol}")
            old = matches[0]
        if old:
            used_ids.add(old["id"])

        value = Decimal(holding["valueUsd"])
        if not value.is_finite() or value < 0:
            raise ValueError(f"Invalid valuation for {symbol}")
        quantity = holding.get("quantity")
        note = [MARKER + key, "Source: ether.fi Cash"]
        if holding.get("apy") is not None:
            note.append(f"APY: {holding['apy']:.2f}%")
        if holding.get("collateral"):
            note.append("Eligible as collateral")
        fields = {"valuation": "manual_total", "totalValue": str(value)}
        if quantity is not None:
            decimals = quantity["decimals"]
            if not isinstance(decimals, int) or not 0 <= decimals <= 36 or not str(quantity["amount"]).isdigit():
                raise ValueError(f"Invalid quantity for {symbol}")
            units = Decimal(quantity["amount"]).scaleb(-decimals)
            note.append(f"Quantity in {quantity['symbol']}")
            if units:
                fields = {
                    "valuation": "manual_price", "quantity": format(units, "f"),
                    "unitPrice": format(value / units, ".18f"),
                }
            elif value == 0:
                fields = {"valuation": "manual_price", "quantity": "0", "unitPrice": "0"}
            else:
                raise ValueError(f"Nonzero value for a zero quantity of {symbol}")

        fields["note"] = "\n".join(note)
        if old:
            fields["id"] = old["id"]
        else:
            if any(p["name"].endswith(f"({symbol})") and p["id"] not in used_ids
                   and not p.get("note", "").startswith(MARKER) for p in positions):
                raise ValueError(f"Review unlinked tracker position for {symbol}")
            fields.update(name=f"{holding['name']} ({symbol})", currency="USD")
            if holding["groupId"] != "crypto":
                fields.update(type="defi", protocol="ether.fi", chainId=str(holding["chainId"]))
            elif symbol in COINS:
                fields.update(type="crypto", coin=COINS[symbol], symbol=symbol)
            else:
                # Keep the holding visible until its token identity can be verified.
                fields.update(type="other")
        plan.append(fields)

    if any(p["id"] not in used_ids for matches in legacy.values() for p in matches):
        raise ValueError("Some original ether.fi positions could not be matched; review before syncing")
    for key, old in by_key.items():
        if key not in seen:
            plan.append({"id": old["id"], "valuation": "manual_total", "totalValue": "0",
                         "note": MARKER + key + "\nAbsent from the latest complete ether.fi snapshot"})
    return plan


def synchronize(args):
    server = JsonRpc([args.codex, "app-server", "--stdio"])
    bridge = None
    try:
        server.request("initialize", {"clientInfo": {"name": "portfolio-etherfi-sync", "version": "1"}})
        server.send({"method": "initialized"})
        thread = server.request("thread/start", {
            "approvalPolicy": "never", "sandbox": "read-only", "ephemeral": True,
        })["thread"]["id"]
        def ether(tool):
            return server.tool("mcpServer/tool/call", {
                "threadId": thread, "server": "etherfi", "tool": tool, "arguments": {},
            }, f"etherfi/{tool}")

        before = ether("get_main_account")
        vault = before.get("address", "")
        if not re.fullmatch(r"0x[0-9a-fA-F]{40}", vault):
            raise ValueError("ether.fi did not return an account vault address")
        vault_digest = hashlib.sha256(vault.lower().encode()).hexdigest()
        if not args.preview and vault_digest != args.vault_digest:
            raise ValueError("The authorized ether.fi vault differs from the configured vault")
        source = ether("get_portfolio")
        if not (source.get("hasVault") and source.get("tradingPositionsIncluded") is True
                and source.get("unrenderableAssetCount") == 0
                and source["accountLabel"] == before["accountLabel"]):
            raise ValueError("ether.fi returned an incomplete portfolio")
        holdings = source["holdings"]
        asset_total = sum(Decimal(h["valueUsd"]) for h in holdings)
        # Compare independent read endpoints, allowing price movement and cent rounding.
        balance = Decimal(before["totalBalance"])
        if abs(balance - asset_total) > max(Decimal("0.10"), balance * Decimal("0.0025")):
            raise ValueError("ether.fi holdings do not reconcile with the reported balance")
        bridge = JsonRpc(args.tracker_command)
        bridge.request("initialize", {
            "protocolVersion": "2025-03-26", "capabilities": {},
            "clientInfo": {"name": "portfolio-etherfi-sync", "version": "1"},
        })
        bridge.send({"method": "notifications/initialized"})

        def tracker(tool, **fields):
            return bridge.tool("tools/call", {"name": tool, "arguments": fields}, f"tracker/{tool}")

        current = tracker("get_portfolio", accountId=args.account)
        if len(current["accounts"]) != 1 or current["accounts"][0]["id"] != args.account:
            raise ValueError("Target tracker account is missing or archived")
        plan = make_plan(holdings, current["positions"])
        if args.preview:
            print(f"Vault digest: {vault_digest}")
            print(f"Preview: {len(holdings)} holdings, {sum('id' not in p for p in plan)} new, USD {asset_total:.2f}")
            return
        for fields in plan:
            if "id" not in fields:
                fields["accountId"] = args.account
            tracker("save_position", **fields)
        verified = tracker("get_portfolio", accountId=args.account)
        expected = {fields["note"].splitlines()[0] for fields in plan}
        observed = [p for p in verified["positions"] if p.get("note", "").split("\n")[0] in expected]
        if len(observed) != len(expected) or abs(sum(Decimal(p["valueUsd"]) for p in observed) - asset_total) > Decimal("0.01"):
            raise ValueError("Tracker verification failed")
        print(f"Synced {len(holdings)} ether.fi holdings, USD {asset_total:.2f}", flush=True)
    finally:
        if bridge:
            bridge.close()
        server.close()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--codex", default="codex")
    parser.add_argument("--tracker-command", required=True, nargs=argparse.REMAINDER,
                        help="Stdio MCP command for the tracker; put this option last")
    parser.add_argument("--account", required=True, help="Existing tracker account UUID")
    parser.add_argument("--vault-digest", help="SHA-256 digest of the authorized vault (from preview)")
    parser.add_argument("--preview", action="store_true", help="Print the plan summary without changing positions")
    args = parser.parse_args()
    if not args.preview and not re.fullmatch(r"[0-9a-f]{64}", args.vault_digest or ""):
        parser.error("--vault-digest is required when writing positions")
    lock_dir = Path.home() / ".cache" / "portfolio-etherfi"
    lock_dir.mkdir(mode=0o700, parents=True, exist_ok=True)
    lock_path = lock_dir / (hashlib.sha256(args.account.encode()).hexdigest() + ".lock")
    with os.fdopen(os.open(lock_path, os.O_CREAT | os.O_WRONLY, 0o600), "w") as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            return
        def timed_out(*_):
            raise TimeoutError("Sync timed out")
        signal.signal(signal.SIGALRM, timed_out)
        signal.alarm(180)
        try:
            synchronize(args)
        finally:
            signal.alarm(0)


if __name__ == "__main__":
    try:
        main()
    except (ValueError, KeyError, TimeoutError, ArithmeticError, OSError) as error:
        print(f"ether.fi sync: {type(error).__name__}: {error}", file=sys.stderr)
        sys.exit(1)
