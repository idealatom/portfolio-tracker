import { expect, it } from 'vitest';
import { fetchEthereumHoldingHistory } from '../../src/lib/server/ethereum-history.ts';
import { fetchDatedCryptoPrices, cryptoInstrument } from '../../src/lib/server/prices.ts';

const address = '0x' + 'a'.repeat(40);
const contract = '0x' + 'b'.repeat(40);
const other = '0x' + 'c'.repeat(40);
const at = '2021-05-10T01:23:45.000Z';
const later = '2021-05-11T01:23:45.000Z';
const hash = (n: number) => '0x' + n.toString(16).padStart(64, '0');
const transfer = (timestamp: string, block: number) => ({ timestamp, block_hash: hash(block), token: { address_hash: contract, type: 'ERC-20' },
  from: { hash: other }, to: { hash: address } });

it('uses actual native block balances, with exact wei and chronological ordering across pages', async () => {
  const history = await fetchEthereumHoldingHistory(address, null, async input => {
    const url = new URL(String(input));
    expect(url.pathname).toBe(`/api/v2/addresses/${address}/coin-balance-history`);
    return Response.json(url.searchParams.has('block_number') ? { items: [{ block_number: 1, block_timestamp: at, value: '0' }], next_page_params: null }
      : { items: [{ block_number: 2, block_timestamp: later, value: '1000000000000000001' }], next_page_params: { block_number: 2, items_count: 50 } });
  });
  expect(history).toEqual([{ at, quantity: '0' }, { at: later, quantity: '1.000000000000000001' }]);
});

it('uses canonical post-block balanceOf and historical decimals for each transfer block', async () => {
  let requests = 0;
  const result = await fetchEthereumHoldingHistory(address, contract, async (input, init) => {
    const url = new URL(String(input));
    if (url.origin === 'https://eth.blockscout.com') {
      expect(url.searchParams.get('token')).toBe(contract);
      return Response.json(url.searchParams.has('index') ? { items: [transfer(at, 1)], next_page_params: null }
        : { items: [transfer(later, 2), transfer(later, 2)], next_page_params: { block_number: 2, index: 8, token: contract } });
    }
    requests++;
    const calls = JSON.parse(String(init?.body));
    expect(calls).toHaveLength(2);
    const n = calls[0].params[1].blockHash === hash(1) ? 1 : 2;
    expect(calls[0].params).toEqual([{ to: contract, data: '0x70a08231' + address.slice(2).padStart(64,'0') }, { blockHash: hash(n), requireCanonical: true }]);
    return Response.json(calls.map((call: { id: number }) => ({ id: call.id, result: hash((n === 1 ? [1_200_000,6] : [32_000,3])[call.id]) })).reverse());
  });
  expect(result).toEqual([{ at, quantity: '1.2' }, { at: later, quantity: '32' }]);
  expect(requests).toBe(2);
});

it('rejects mismatched token identity, broken pagination and unavailable archive state', async () => {
  const wrongToken = { ...transfer(at, 1), token: { address_hash: other, type: 'ERC-20' } };
  for (const invalid of [{ items: [wrongToken], next_page_params: null }, { items: [transfer(at,1)], next_page_params: { token: other } }]) {
    await expect(fetchEthereumHoldingHistory(address, contract, async () => Response.json(invalid))).rejects.toThrow('blockscout_invalid_response');
  }
  await expect(fetchEthereumHoldingHistory(address, contract, async (input) => Response.json(String(input).includes('/addresses/')
    ? { items: [transfer(at,1)], next_page_params: null } : [{ id: 0, error: 'pruned' }]))).rejects.toThrow('blockscout_invalid_response');
});

it('matches only nearby historical market quotes to the requested dates', async () => {
  const instrument = cryptoInstrument({ chainId:'1', contractAddress:null, native:true, symbol:'ETH' })!;
  const seconds = Date.parse(at)/1000;
  const prices = await fetchDatedCryptoPrices(instrument,[at,later],async input => {
    const url = new URL(String(input));
    expect(url.pathname).toBe('/batchHistorical');
    expect(JSON.parse(url.searchParams.get('coins')!)).toEqual({ 'coingecko:ethereum': [seconds, seconds+86_400] });
    return Response.json({ coins: { 'coingecko:ethereum': { prices: [
      { timestamp: seconds+10, price: 3000, confidence: 0.99 }, { timestamp: seconds, price: 15, confidence: 0.2 }
    ] } } });
  });
  expect([...prices]).toEqual([[at,'3000']]);
});

it('keeps each transfer log with its counterparty and exact amount even when several logs share a transaction', async () => {
  const received = { ...transfer(at,1), transaction_hash: hash(8), log_index: 4, total: { value: '345678901' } };
  const sent = { ...received, from: { hash: address }, to: { hash: other }, log_index: 7, total: { value: '50000000' } };
  const fetchHistory = (items: unknown[]) => fetchEthereumHoldingHistory(address, contract, async input =>
    Response.json(String(input).includes('/addresses/') ? { items, next_page_params: null }
      : [{ id: 0, result: hash(10) },{ id: 1, result: hash(8) }]));
  expect(await fetchHistory([sent,received,sent])).toEqual([{ at, quantity: '0.0000001', transfers: [
    { chainId:'1', contractAddress:contract, transactionHash:hash(8), logIndex:4, direction:'received', counterparty:other, quantity:'3.45678901' },
    { chainId:'1', contractAddress:contract, transactionHash:hash(8), logIndex:7, direction:'sent', counterparty:other, quantity:'0.5' }
  ] }]);
  await expect(fetchHistory([sent,{ ...sent,total:{ value:'200' } }])).rejects.toThrow('blockscout_invalid_response');
});
