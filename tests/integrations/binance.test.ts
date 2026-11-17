import { createHmac } from 'node:crypto';
import { expect, it } from 'vitest';
import type { Rpc, ServerConfig, StoredPortfolio } from '../../src/lib/server/api.ts';
import { runRefresh } from '../../src/lib/server/refresh.ts';

const ownerId = '11111111-1111-4111-8111-111111111111';
const config: ServerConfig = { supabaseUrl: 'https://project.supabase.co', anonKey: 'public', serviceRoleKey: 'secret',
  allowedOrigin: 'https://portfolio.example', cronSecret: 'cron', binance: { ownerId, apiKey: 'test-key', secret: 'test-secret' } };

it('syncs all Binance sections atomically, reuses positions, and rejects incomplete or writable connections', async () => {
  let saved: StoredPortfolio = { accounts: [], positions: [], observations: [], quotes: [], instruments: [], snapshots: [],
    settings: { timezone: 'UTC', observationStartedAt: null }, version: 1 };
  let attempt = 0;
  const rpc: Rpc = async <T>(name: string, params: Record<string, unknown> = {}) => {
    if (name === 'get_portfolio') return structuredClone(saved) as T;
    if (name === 'acquire_refresh') return { status: 'acquired', runId: 'run-' + ++attempt, leaseToken: 'lease' } as T;
    if (name === 'claim_quote_refresh') return false as T;
    if (name === 'claim_binance_refresh') return true as T;
    if (name === 'commit_portfolio') saved = params.p_state as StoredPortfolio;
    return undefined as T;
  };
  let free = '0.00000001';
  let fundingFails = false;
  let writable = false;
  let privateReads = 0;
  const transport: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    if (url.host === 'coins.llama.fi') return Response.json({ coins: { 'coingecko:tether': { price: 0.99, timestamp: Math.floor(Date.now() / 1000) } } });
    expect(url.host).toBe('api.binance.com');
    if (url.pathname === '/api/v3/time') return Response.json({ serverTime: Date.now() });
    if (url.pathname === '/api/v3/ticker/price') return Response.json([{ symbol: 'BTCUSDT', price: '100000' }, { symbol: 'LDOUSDT', price: '1' }]);
    const params = new URLSearchParams(init?.method === 'POST' ? String(init.body) : url.search);
    const signature = params.get('signature');
    params.delete('signature');
    expect(new Headers(init?.headers).get('X-MBX-APIKEY')).toBe(config.binance!.apiKey);
    expect(signature).toBe(createHmac('sha256', config.binance!.secret).update(params.toString()).digest('hex'));
    if (url.pathname.endsWith('/apiRestrictions')) return Response.json({ enableReading: true, enableWithdrawals: writable });
    privateReads++;
    switch (url.pathname) {
      case '/api/v3/account': return Response.json({ balances: [
        { asset: 'BTC', free, locked: '0' }, { asset: 'LDUSDT', free: '7', locked: '0' }, { asset: 'LDO', free: '1', locked: '0' }
      ] });
      case '/sapi/v1/asset/get-funding-asset':
        expect(init?.method).toBe('POST');
        return fundingFails ? new Response('provider detail', { status: 500 }) :
          Response.json([{ asset: 'USDT', free: '2', locked: '1', freeze: '0.5', withdrawing: '5' }]);
      case '/sapi/v1/simple-earn/flexible/position':
        return Response.json({ rows: [{ asset: 'USDT', productId: 'USDT001', totalAmount: '7', canRedeem: true }], total: 1 });
      case '/sapi/v1/simple-earn/locked/position':
        return Response.json({ rows: [{ asset: 'BTC', positionId: 123, amount: '0.1' }, { asset: 'BTC', positionId: 124, amount: '0.2' }], total: 2 });
      default: throw new Error('Unexpected Binance endpoint');
    }
  };

  expect((await runRefresh(ownerId, 'cron', {}, rpc, config, transport)).status).toBe('complete');
  expect(saved.accounts).toHaveLength(1);
  expect(saved.positions.map(p => [p.pool, p.name, p.quantity, p.locked])).toEqual([
    ['Simple Earn Flexible', 'USDT', '7', false], ['Simple Earn Locked', 'BTC', '0.3', true],
    ['Spot', 'BTC', '0.00000001', false], ['Spot', 'LDO', '1', false],
    ['Funding', 'USDT', '2', false], ['Funding', 'USDT', '1.5', true]
  ]);
  expect(saved.quotes.find(q => q.instrumentId === 'binance:BTC')?.price).toBe('99000');
  const initial = saved.positions.map(p => p.id);
  free = '0';
  const accountId = saved.accounts[0].id;
  expect((await runRefresh(ownerId, 'manual', { accountId }, rpc, config, transport)).status).toBe('complete');
  expect(saved.positions.find(p => p.id === initial[2])).toMatchObject({ closed: true, quantity: '0' });
  free = '2';
  await runRefresh(ownerId, 'cron', {}, rpc, config, transport);
  expect(saved.positions.map(p => p.id)).toEqual(initial);
  expect(saved.positions.find(p => p.id === initial[2])).toMatchObject({ closed: false, quantity: '2' });
  const beforeFailure = structuredClone(saved);
  fundingFails = true;
  expect(await runRefresh(ownerId, 'cron', {}, rpc, config, transport)).toMatchObject({ status: 'partial', errors: [{ code: 'binance_unavailable' }] });
  writable = true;
  const beforePermissions = privateReads;
  expect(await runRefresh(ownerId, 'cron', {}, rpc, config, transport)).toMatchObject({ status: 'partial', errors: [{ code: 'binance_read_only_required' }] });
  expect(privateReads).toBe(beforePermissions);
  expect(saved).toEqual(beforeFailure);
});
