import { HDKey } from '@scure/bip32';
import { expect, it } from 'vitest';
import { bitcoinAddress } from '../../src/lib/domain/bitcoin.ts';
import { fetchBitcoinHoldingHistory } from '../../src/lib/server/bitcoin-history.ts';

// A deterministic test-only watch key; the transport never leaves this process.
const key = HDKey.fromMasterSeed(new Uint8Array(32).fill(9)).derive("m/84'/0'/0'");
const address = (branch: number) => bitcoinAddress(key.deriveChild(branch).deriveChild(0).publicKey!, 'native-segwit');
const receive = address(0), change = address(1);
const account = { bitcoinXpub: key.publicExtendedKey, bitcoinScanMode: 'native-segwit' as const };
const output = (address: string, value: number) => ({ scriptpubkey_address: address, value });
const tx = (height: number, vin: unknown[], vout: unknown[]) => ({
  txid: height.toString(16).padStart(64, '0'), vin, vout,
  status: { confirmed: true, block_height: height, block_time: 1_600_000_000 + height, block_hash: String(height).padStart(64, '0') }
});
const receipts = Array.from({ length: 26 }, (_, i) => tx(i + 1, [{ is_coinbase: true }], [output(receive, 1000)]));
const spend = tx(27, [{ prevout: output(receive, 1000) }], [output(change, 749), output('merchant', 250)]);

function explorer(incomplete = false): typeof fetch {
  return async input => {
    const url = new URL(String(input));
    expect(url.origin).toBe('https://blockstream.info');
    if (url.pathname.endsWith('/blocks')) return Response.json([{ id: 'f'.repeat(64), timestamp: 1_600_001_000, height: 100 }]);
    const [, , , addr, history, , cursor] = url.pathname.split('/');
    if (!history) return Response.json({ address: addr, chain_stats: {
      tx_count: addr === receive ? 27 : addr === change ? 1 : 0, funded_txo_sum: addr === receive ? 26_000 : addr === change ? 749 : 0, spent_txo_sum: addr === receive ? 1_000 : 0
    } });
    if (addr === change) return Response.json([spend]);
    const transactions = [...receipts, spend].reverse();
    if (cursor) expect(cursor).toBe(transactions[24].txid);
    return Response.json(cursor ? transactions.slice(incomplete ? 26 : 25) : transactions.slice(0, 25));
  };
}

it('paginates confirmed transfers, accounts for change and fees, and dates exact satoshi balances', async () => {
  const points = await fetchBitcoinHoldingHistory(account, explorer(), '');
  expect(points).toHaveLength(28);
  expect(points[0]).toEqual({ at: '2020-09-13T12:26:41.000Z', quantity: '0.00001000' });
  expect(points.at(-2)?.quantity).toBe('0.00025749');
  expect(points.at(-1)).toEqual({ at: '2020-09-13T12:43:20.000Z', quantity: '0.00025749' });
});

it('rejects a missing page before producing any Bitcoin history', async () => {
  await expect(fetchBitcoinHoldingHistory(account, explorer(true))).rejects.toThrow(/incomplete or changing/);
});
