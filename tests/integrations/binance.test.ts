import { createHmac } from 'node:crypto';
import { afterEach, beforeEach, expect, it } from 'vitest';
import type { PGlite } from '@electric-sql/pglite';
import { evaluatePortfolio } from '../../src/lib/domain/valuation.ts';
import type { Account } from '../../src/lib/domain/types.ts';
import { createHandler } from '../../src/lib/server/api.ts';
import { openTestDatabase } from '../database/harness.ts';
import { PASSWORD, realDatabase } from './support.ts';

const ownerId = '11111111-1111-4111-8111-111111111111';
const credentials = (key: string) => ({ apiKey: 'api-key-' + key, secret: 'api-secret-' + key });
const accounts = new Map([['one', { uid: 100, quantity: '1.25' }], ['two', { uid: 200, quantity: '2.5' }], ['alternate', { uid: 100, quantity: '3' }]]);
let failure: 'funding' | 'limit' | 'permissions' | undefined;
let calls = 0;
const transport: typeof fetch = async (input, init) => {
  const url = new URL(String(input));
  if (url.host === 'coins.llama.fi') return Response.json({ coins: { 'coingecko:tether': { price: 0.99, timestamp: Math.floor(Date.now() / 1000) } } });
  if (url.host !== 'api.binance.com') throw new Error('Unexpected source');
  calls++;
  if (url.pathname === '/api/v3/time') return Response.json({ serverTime: Date.now() });
  if (url.pathname === '/api/v3/ticker/price') return Response.json([{ symbol: 'BTCUSDT', price: '100000' }, { symbol: '币安人生USDT', price: '2' }]);
  const key = new Headers(init?.headers).get('X-MBX-APIKEY')?.replace('api-key-', '') ?? '';
  const params = new URLSearchParams(init?.method === 'POST' ? String(init.body) : url.search);
  const signature = params.get('signature');
  params.delete('signature');
  const account = accounts.get(key);
  if (!account || signature !== createHmac('sha256', credentials(key).secret).update(params.toString()).digest('hex')) {
    return new Response(null, { status: 401 });
  }
  if (url.pathname.endsWith('/apiRestrictions')) return Response.json({ enableReading: true, enableWithdrawals: failure === 'permissions' });
  if (url.pathname === '/api/v3/account') return Response.json({ uid: account.uid, balances: [{ asset: 'BTC', free: account.quantity, locked: '0' }] });
  if (url.pathname.endsWith('/get-funding-asset')) {
    if (failure === 'limit') return new Response(null, { status: 429, headers: { 'Retry-After': '60' } });
    if (failure === 'funding') return new Response(null, { status: 500 });
    return Response.json([{ asset: 'USDT', free: '2', locked: '1', freeze: '0.5' }]);
  }
  if (url.pathname.endsWith('/flexible/position')) {
    return Response.json({ rows: [{ asset: '币安人生', productId: 'flex-token', totalAmount: '7', canRedeem: true }], total: 1 });
  }
  if (url.pathname.endsWith('/locked/position')) {
    return Response.json({ rows: [{ asset: 'BTC', positionId: 123, amount: '0.1' }, { asset: 'BTC', positionId: 124, amount: '0.2' }], total: 2 });
  }
  throw new Error('Unexpected Binance endpoint');
};

let db: PGlite;
let server: ReturnType<typeof createHandler>;
let cookie: string;
const post = (input: Record<string, unknown>) => server(new Request('https://portfolio.example/api', {
  method: 'POST', headers: { cookie: cookie ?? '' }, body: JSON.stringify(input)
}));
const read = async () => (await post({ action: 'read' })).json();
const save = async (account: Account, key?: string) => post({
  action: 'save_account', account, binanceCredentials: key ? credentials(key) : undefined,
  expectedVersion: (await read()).version, idempotencyKey: crypto.randomUUID()
});
const exchange = (name: string): Account => ({
  id: crypto.randomUUID(), ownerId, name, kind: 'exchange', source: 'binance', address: null,
  valuationMode: 'detailed', totalValueUsd: null, totalObservedAt: null, observationId: null,
  detailComplete: false, stale: true, archived: false, version: 0
});
const refresh = async (accountId: string) => (await post({ action: 'refresh', accountId })).json();

beforeEach(async () => {
  failure = undefined;
  calls = 0;
  cookie = '';
  db = await openTestDatabase([ownerId]);
  server = createHandler({ password: PASSWORD }, realDatabase(db), transport);
  cookie = (await post({ action: 'sign_in', password: PASSWORD })).headers.get('set-cookie')!.split(';')[0];
});
afterEach(async () => { await db?.close(); });

async function connectPair() {
  const first = exchange('Personal Binance');
  const second = exchange('Business Binance');
  for (const [account, key] of [[first, 'one'], [second, 'two']] as const) {
    const result = await save(account, key);
    expect(result.status, await result.clone().text()).toBe(200);
  }
  return [first, second] as const;
}

it('keeps two Binance accounts isolated and never exports their credentials', async () => {
  const [first, second] = await connectPair();
  expect((await save(exchange('Duplicate'), 'alternate')).status).toBe(409);
  failure = 'permissions';
  expect(await (await save(exchange('Writable key'), 'one')).json()).toMatchObject({ error: { code: 'binance_read_only_required' } });
  failure = undefined;
  expect(evaluatePortfolio((await read()).state)).toMatchObject({ quality: 'partial', totalCount: 2, valuedCount: 0 });
  expect((await refresh(first.id)).refresh.status).toBe('complete');
  const result = await refresh(second.id);
  expect(result.refresh.status).toBe('complete');
  const spot = result.state.positions.filter((position: { pool: string }) => position.pool === 'Spot');
  expect(spot).toHaveLength(2);
  expect(spot).toEqual(expect.arrayContaining([
    expect.objectContaining({ accountId: first.id, quantity: '1.25' }),
    expect.objectContaining({ accountId: second.id, quantity: '2.5' })
  ]));
  expect(result.state.positions).toEqual(expect.arrayContaining([
    expect.objectContaining({ accountId: first.id, pool: 'Simple Earn Flexible', name: '币安人生', quantity: '7', locked: false }),
    expect.objectContaining({ accountId: second.id, pool: 'Simple Earn Locked', name: 'BTC', quantity: '0.3', locked: true })
  ]));
  expect(result.state.quotes).toEqual(expect.arrayContaining([
    expect.objectContaining({ instrumentId: 'binance:BTC', price: '99000' }),
    expect.objectContaining({ instrumentId: 'binance:币安人生', price: '1.98' })
  ]));

  const current = result.state.accounts.find((account: Account) => account.id === first.id);
  const swapped = await save(current, 'two');
  expect(swapped.status).toBe(409);
  const rotated = await save({ ...current, name: 'Renamed' }, 'alternate');
  expect(rotated.status, await rotated.clone().text()).toBe(200);
  const renamed = (await rotated.json()).state.accounts.find((account: Account) => account.id === first.id);
  expect((await save({ ...renamed, name: 'Renamed again' })).status).toBe(200);
  const change = await refresh(first.id);
  expect(change.refresh.status).toBe('complete');
  expect(change.state.positions).toEqual(expect.arrayContaining([
    expect.objectContaining({ id: spot.find((p: { accountId: string }) => p.accountId === first.id).id, quantity: '3' }),
    expect.objectContaining({ id: spot.find((p: { accountId: string }) => p.accountId === second.id).id, quantity: '2.5' })
  ]));
  expect(JSON.stringify(change)).not.toMatch(/api-key-|api-secret-/);
  const exported = (await (await post({ action: 'export_json' })).json()).backup;
  expect(exported).not.toMatch(/api-key-|api-secret-/);
  const { preview } = await (await post({ action: 'preview_import', backup: JSON.parse(exported) })).json();
  expect(preview.valid, JSON.stringify(preview.issues)).toBe(true);

  const restoredDb = await openTestDatabase([ownerId]);
  try {
    server = createHandler({ password: PASSWORD }, realDatabase(restoredDb), transport);
    cookie = (await post({ action: 'sign_in', password: PASSWORD })).headers.get('set-cookie')!.split(';')[0];
    const imported = await post({ action: 'import_json', backup: JSON.parse(exported), expectedVersion: 0, idempotencyKey: 'restore-binance' });
    expect(imported.status, await imported.clone().text()).toBe(200);
    const restored: Account = (await imported.json()).state.accounts.find((row: Account) => row.name === 'Renamed again');
    expect((await save(restored, 'two')).status).toBe(409);
    expect((await save(restored, 'alternate')).status).toBe(200);
    const afterRestore = await refresh(restored.id);
    expect(afterRestore.state.positions.filter((row: { pool: string }) => row.pool === 'Spot')).toEqual(expect.arrayContaining([
      expect.objectContaining({ accountId: restored.id, quantity: '3' })
    ]));
  } finally { await restoredDb.close(); }
});

it('preserves balances after a partial read and shares Binance backoff across accounts', async () => {
  const [first, second] = await connectPair();
  await refresh(first.id);
  await refresh(second.id);
  await db.exec("update binance_connections set attempted_at = now() - interval '2 hours'");
  const before = await read();
  failure = 'funding';
  const partial = await refresh(second.id);
  expect(partial.refresh.errors).toEqual([expect.objectContaining({ accountId: second.id, code: 'binance_unavailable' })]);
  expect(partial.state.positions).toEqual(before.state.positions);
  failure = 'limit';
  const failed = await refresh(first.id);
  expect(failed.refresh.errors).toEqual([expect.objectContaining({ accountId: first.id, code: 'binance_rate_limited', retryAfter: expect.any(String) })]);
  expect(failed.state.positions).toEqual(before.state.positions);
  expect(failed.state.accounts).toEqual(before.state.accounts);
  const afterFailure = calls;
  failure = undefined;
  const deferred = await refresh(second.id);
  expect(deferred.refresh.errors).toEqual([expect.objectContaining({ accountId: second.id, code: 'binance_rate_limited' })]);
  expect(calls).toBe(afterFailure);
});

it('syncs due Binance accounts after a deferred DeBank turn and skips paused accounts', async () => {
  const pair = await connectPair();
  server = createHandler({ password: PASSWORD, renderer: {
    name: 'cloudflare', dailyLimitSeconds: 420, walletLimit: 10,
    render: async () => { throw new Error('DeBank browser is over its daily budget'); }
  } }, realDatabase(db), transport);
  const wallet: Account = { ...exchange('DeBank wallet'), id: '00000000-0000-4000-8000-000000000000',
    kind: 'evm', source: 'debank', address: '0x0000000000000000000000000000000000000001' };
  expect((await save(wallet)).status).toBe(200);
  await db.exec(`
    insert into source_refresh_slots(source,next_allowed_at) values ('fx',now() + interval '2 hours');
    insert into browser_budget(day,charged_seconds) values ((now() at time zone 'UTC')::date,420);
  `);
  const run = async () => {
    await db.exec("update profiles set last_dispatch_at = now() - interval '6 minutes'; update refresh_runs set started_at = started_at - interval '2 minutes'");
    return server.cron();
  };
  expect(await run()).toMatchObject({ status: 'deferred', errors: [expect.objectContaining({ code: 'daily_budget' })] });
  expect((await run()).status).toBe('complete');
  expect((await run()).status).toBe('complete');
  expect((await read()).state.positions.filter((position: { pool: string }) => position.pool === 'Spot')).toHaveLength(2);
  const synced = await read();
  const syncedFirst: Account = synced.state.accounts.find((account: Account) => account.id === pair[0].id);
  expect((await save({ ...syncedFirst, syncPaused: true })).status).toBe(200);
  await db.exec("update binance_connections set attempted_at = now() - interval '2 hours'");
  await run();
  await run();
  const result = await read();
  expect(result.state.accounts.find((account: Account) => account.id === pair[0].id)).toMatchObject({ observationId: syncedFirst.observationId, syncPaused: true });
  const second: Account = result.state.accounts.find((account: Account) => account.id === pair[1].id);
  expect(second.observationId).not.toBe(synced.state.accounts.find((account: Account) => account.id === second.id).observationId);
});
