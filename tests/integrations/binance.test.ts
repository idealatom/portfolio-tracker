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
let failure: 'funding' | 'limit' | 'permissions' | 'usdt_quote' | 'earn_page' | undefined;
let balances: 'empty' | 'paginated' | 'mixed' | undefined;
let calls = 0;
const transport: typeof fetch = async (input, init) => {
  const url = new URL(String(input));
  if (url.host === 'coins.llama.fi') return Response.json({
    coins: failure === 'usdt_quote' ? {} : { 'coingecko:tether': { price: 0.99, timestamp: Math.floor(Date.now() / 1000) - 7200 } }
  });
  if (url.host !== 'api.binance.com') throw new Error('Unexpected source');
  calls++;
  if (url.pathname === '/api/v3/time') return Response.json({ serverTime: Date.now() });
  if (url.pathname === '/api/v3/ticker/price') return Response.json([
    { symbol: 'BTCUSDT', price: '100000' },
    { symbol: 'USDT币安人生', price: '0.5' },
    ...(url.searchParams.get('symbolStatus') === 'TRADING' ? [] : [{ symbol: 'EOSUSDT', price: '0.7799' }])
  ]);
  const key = new Headers(init?.headers).get('X-MBX-APIKEY')?.replace('api-key-', '') ?? '';
  const params = new URLSearchParams(init?.method === 'POST' ? String(init.body) : url.search);
  const signature = params.get('signature');
  params.delete('signature');
  const account = accounts.get(key);
  if (!account || signature !== createHmac('sha256', credentials(key).secret).update(params.toString()).digest('hex')) {
    return new Response(null, { status: 401 });
  }
  if (url.pathname.endsWith('/apiRestrictions')) return Response.json({ enableReading: true, enableWithdrawals: failure === 'permissions' });
  if (url.pathname === '/api/v3/account') return Response.json({ uid: account.uid, balances: balances === 'empty' ? [] : [{ asset: 'BTC', free: account.quantity, locked: '0' }] });
  if (url.pathname.endsWith('/get-funding-asset')) {
    if (failure === 'limit') return new Response(null, { status: 429, headers: { 'Retry-After': '60' } });
    if (failure === 'funding') return new Response(null, { status: 500 });
    return Response.json(balances === 'empty' ? [] : [
      { asset: 'USDT', free: '2', locked: '1', freeze: '0.5' },
      ...(balances === 'mixed' ? ['EOS', 'COP', 'IDR', 'KZT', 'THB'].map(asset => ({ asset, free: '1', locked: '0', freeze: '0' })) : [])
    ]);
  }
  if (url.pathname.endsWith('/flexible/position')) {
    if (balances === 'empty') return Response.json({ rows: [], total: 0 });
    return Response.json({ rows: [{ asset: '币安人生', productId: 'flex-token', totalAmount: '7', canRedeem: true }], total: 1 });
  }
  if (url.pathname.endsWith('/locked/position')) {
    if (balances === 'empty') return Response.json({ rows: [], total: 0 });
    if (balances === 'paginated') {
      const firstPage = url.searchParams.get('current') === '1';
      return Response.json({
        rows: Array.from({ length: firstPage ? 100 : 1 }, (_, i) => ({
          asset: 'BTC', positionId: i + (firstPage || failure === 'earn_page' ? 1 : 101), amount: '0.1'
        })),
        total: 101
      });
    }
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
const runCron = async () => {
  await db.exec("update profiles set last_dispatch_at = now() - interval '6 minutes'; update refresh_runs set started_at = started_at - interval '2 minutes'");
  return server.cron();
};

beforeEach(async () => {
  failure = undefined;
  balances = undefined;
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
  balances = 'mixed';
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
    expect.objectContaining({ accountId: second.id, pool: 'Simple Earn Locked', name: 'BTC', quantity: '0.3', locked: true }),
    expect.objectContaining({ accountId: second.id, pool: 'Funding', name: 'USDT', quantity: '2', locked: false }),
    expect.objectContaining({ accountId: second.id, pool: 'Funding', name: 'USDT', quantity: '1.5', locked: true })
  ]));
  expect(result.state.quotes).toEqual(expect.arrayContaining([
    expect.objectContaining({ instrumentId: 'binance:BTC', price: '99000' }),
    expect.objectContaining({ instrumentId: 'binance:币安人生', price: '1.98' })
  ]));
  expect(result.state.positions).toContainEqual(expect.objectContaining({ instrumentId: 'binance:EOS', quantity: '1' }));
  expect(result.state.quotes).not.toContainEqual(expect.objectContaining({ instrumentId: 'binance:EOS' }));
  for (const currency of ['COP', 'IDR', 'KZT', 'THB']) {
    expect(result.state.positions).toContainEqual(expect.objectContaining({ assetType: 'cash', valuationMode: 'fx', currency, quantity: '1' }));
  }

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

it('shows an existing exchange as awaiting its first Binance sync after connecting it', async () => {
  const manual: Account = { ...exchange('Binance'), source: 'manual', totalObservedAt: '2026-11-01T00:00:00Z', stale: false };
  const saved = await save(manual);
  expect(saved.status).toBe(200);
  const result = await save({ ...(await saved.json()).state.accounts[0], source: 'binance' }, 'one');
  expect(result.status, await result.clone().text()).toBe(200);
  const { state } = await result.json();
  expect(state.accounts[0]).toMatchObject({ totalObservedAt: null, stale: true });
  expect(evaluatePortfolio(state)).toMatchObject({ quality: 'partial', valuedCount: 0 });
});

it('imports all Earn pages, rejects repeated rows and closes positions only after a complete empty read', async () => {
  const account = exchange('Binance');
  expect((await save(account, 'one')).status).toBe(200);
  balances = 'paginated';
  const first = await refresh(account.id);
  expect(first.refresh.status).toBe('complete');
  expect(first.state.positions).toContainEqual(expect.objectContaining({ pool: 'Simple Earn Locked', quantity: '10.1', locked: true }));

  const allowRetry = () => db.exec("update binance_connections set attempted_at = now() - interval '2 hours'");
  await allowRetry();
  failure = 'earn_page';
  const duplicate = await refresh(account.id);
  expect(duplicate.refresh.errors).toEqual([expect.objectContaining({ code: 'binance_invalid_response' })]);
  expect(duplicate.state.positions).toEqual(first.state.positions);

  await allowRetry();
  balances = 'empty';
  const empty = await refresh(account.id);
  expect(empty.refresh.status).toBe('complete');
  expect(empty.state.positions.map(({ id, closed, quantity }: { id: string; closed: boolean; quantity: string }) => ({ id, closed, quantity })))
    .toEqual(first.state.positions.map(({ id }: { id: string }) => ({ id, closed: true, quantity: '0' })));
  expect(evaluatePortfolio(empty.state).items).toHaveLength(0);
});

it('keeps balances when the USD reference price is missing, and keeps pricing them once the account is kept by hand', async () => {
  const account = exchange('Binance');
  expect((await save(account, 'one')).status).toBe(200);
  failure = 'usdt_quote';
  const first = await refresh(account.id);
  expect(first.refresh.errors).toEqual([expect.objectContaining({ code: 'binance_prices_unavailable' })]);
  expect(first.state.positions).toContainEqual(expect.objectContaining({ accountId: account.id, instrumentId: 'binance:BTC', quantity: '1.25' }));
  expect(first.state.quotes).toHaveLength(0);

  // Turning the account manual hands its balances over and forgets the API key.
  expect((await save({ ...first.state.accounts[0], source: 'manual' })).status).toBe(200);
  expect((await db.query('select account_id from binance_connections where account_id=$1', [account.id])).rows).toEqual([]);
  failure = undefined;
  const beforePricing = calls;
  await db.exec("insert into source_refresh_slots(source,next_allowed_at) values ('fx',now() + interval '2 hours')");
  expect(await runCron()).toMatchObject({ status: 'complete' });
  const priced = await read();
  const kept = (positions: { accountId: string; instrumentId: string | null; quantity: string | null; source: string }[]) => positions.filter(position => position.accountId === account.id).map(({ instrumentId, quantity }) => ({ instrumentId, quantity }));
  expect(kept(priced.state.positions)).toEqual(kept(first.state.positions));
  expect(priced.state.positions.filter((position: { accountId: string; closed: boolean }) => position.accountId === account.id && !position.closed).every((position: { source: string }) => position.source === 'manual')).toBe(true);
  const btc = priced.state.quotes.find((quote: { instrumentId: string }) => quote.instrumentId === 'binance:BTC');
  expect(btc).toMatchObject({ price: '99000', observedAt: btc.fetchedAt });
  expect(calls - beforePricing).toBe(1);
});

it('syncs due Binance accounts after a deferred DeBank turn and skips accounts kept by hand', async () => {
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
  expect(await runCron()).toMatchObject({ status: 'deferred', errors: [expect.objectContaining({ code: 'daily_budget' })] });
  expect((await runCron()).status).toBe('complete');
  expect((await runCron()).status).toBe('complete');
  expect((await read()).state.positions.filter((position: { pool: string }) => position.pool === 'Spot')).toHaveLength(2);
  const synced = await read();
  const syncedFirst: Account = synced.state.accounts.find((account: Account) => account.id === pair[0].id);
  expect((await save({ ...syncedFirst, source: 'manual' })).status).toBe(200);
  await db.exec("update binance_connections set attempted_at = now() - interval '2 hours'");
  await runCron();
  await runCron();
  const result = await read();
  expect(result.state.accounts.find((account: Account) => account.id === pair[0].id)).toMatchObject({ source: 'manual', observationId: null });
  const second: Account = result.state.accounts.find((account: Account) => account.id === pair[1].id);
  expect(second.observationId).not.toBe(synced.state.accounts.find((account: Account) => account.id === second.id).observationId);
});
