"""Regression tests for matching ether.fi holdings to existing tracker positions."""
import runpy
import unittest
from pathlib import Path


make_plan = runpy.run_path(
    str(Path(__file__).resolve().parents[1] / "scripts" / "sync-etherfi.py")
)["make_plan"]


def holding(symbol="liquidUSD"):
    return {
        "vault": "cash", "chainId": 10, "groupId": "liquidVaults",
        "symbol": symbol, "name": "USD Yield", "valueUsd": "1234.56",
        "quantity": None,
    }


class ReconciliationTest(unittest.TestCase):
    def test_adopts_existing_id_and_reuses_it_on_retry(self):
        original = {"id": "existing", "name": "USD Yield (liquidUSD)",
                    "note": "ether.fi Cash · снимок 2026-11-18"}
        first, = make_plan([holding()], [original])
        self.assertEqual(first["id"], original["id"])
        self.assertEqual(first["totalValue"], "1234.56")
        self.assertEqual(make_plan([holding()], [{**original, "note": first["note"]}]), [first])

    def test_ambiguous_symbol_fails_before_writes(self):
        first = {"id": "a", "name": "USD Yield (liquidUSD)", "note": "ether.fi Cash · snapshot"}
        with self.assertRaises(ValueError):
            make_plan([holding()], [first, {**first, "id": "b"}])

    def test_missing_linked_holding_zeroes_existing_id_only(self):
        linked = {"id": "linked", "note": "ether.fi sync: cash:10:liquidUSD"}
        unrelated = {"id": "other", "note": "manual"}
        position, = make_plan([], [linked, unrelated])
        self.assertEqual((position["id"], position["totalValue"]), ("linked", "0"))

    def test_known_quantity_is_preserved(self):
        asset = {**holding(), "quantity": {"amount": "32644409691548519",
                                           "decimals": 18, "symbol": "ETH"}}
        position, = make_plan([asset], [])
        self.assertEqual(position["quantity"], "0.032644409691548519")
        self.assertEqual(position["valuation"], "manual_price")


if __name__ == "__main__":
    unittest.main()
