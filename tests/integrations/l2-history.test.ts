import { expect, it } from 'vitest';
import { supportsChainHistory } from '../../src/lib/domain/holding-history.ts';
import { newInstrument, newPosition } from '../../src/lib/domain/records.ts';
import type { Account } from '../../src/lib/domain/types.ts';
import { fetchEthereumHoldingHistory } from '../../src/lib/server/ethereum-history.ts';

const address = '0x000000000000000000000000000000000000dead';
const contract = '0x4200000000000000000000000000000000000006';
const account = { id: 'wallet', kind: 'evm', address } as Account;
const token = newInstrument({ id: 'op-weth', name: 'Wrapped Ether', symbol: 'WETH', assetType: 'crypto', contractAddress: contract, chainId: '10' });
const holding = newPosition({ id: 'held', ownerId: 'u', accountId: account.id, observedAt: '2025-03-04T00:00:00Z', name: token.name, assetType: 'crypto', chainId: '10', instrumentId: token.id });

it('allows direct Optimism holdings and rejects unavailable or mismatched networks before looking up a wallet', async () => {
  expect(supportsChainHistory(holding, account, token)).toBe(true);
  expect(supportsChainHistory(holding, account, { ...token, contractAddress: null, native: true })).toBe(true);
  expect(supportsChainHistory({ ...holding, chainId: '1' }, account, token)).toBe(false);
  for (const chainId of ['8453', '42161']) {
    expect(supportsChainHistory({ ...holding, chainId }, account, { ...token, chainId })).toBe(false);
    await expect(fetchEthereumHoldingHistory(address, contract, async () => { throw Error('Unexpected lookup'); }, chainId)).rejects.toThrow(/unavailable for this network/);
  }
});

it('uses the Optimism explorer and confirms token balances at its block hash on the Optimism RPC', async () => {
  const hash = '0x' + 'b'.repeat(64);
  const timestamp = '2025-03-04T00:00:00.000Z';
  const result = await fetchEthereumHoldingHistory(address, contract, async (input, init) => {
    const url = new URL(String(input));
    if (init?.method === 'POST') {
      expect(url.origin).toBe('https://mainnet.optimism.io');
      const calls = JSON.parse(String(init.body));
      expect(calls).toHaveLength(2);
      for (const call of calls) {
        expect(call.method).toBe('eth_call');
        expect(call.params[0].to).toBe(contract);
        expect(call.params[1]).toEqual({ blockHash: hash, requireCanonical: true });
      }
      return Response.json([5n * 10n ** 18n, 18n].map((n, id) => ({ jsonrpc: '2.0', id, result: '0x' + n.toString(16).padStart(64, '0') })));
    }
    expect(url.origin).toBe('https://explorer.optimism.io');
    expect(url.searchParams.get('token')).toBe(contract);
    return Response.json({ items: [{ block_hash: hash, timestamp, token: { address_hash: contract, type: 'ERC-20' }, from: { hash: address }, to: { hash: contract } }], next_page_params: null });
  }, '10');
  expect(result).toEqual([{ at: timestamp, quantity: '5' }]);
});
