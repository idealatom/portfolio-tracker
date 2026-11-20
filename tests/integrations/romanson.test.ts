import type { PGlite } from '@electric-sql/pglite';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { evaluatePortfolio, evaluatePosition } from '../../src/lib/domain/valuation.ts';
import type { Account, Position } from '../../src/lib/domain/types.ts';
import { createHandler } from '../../src/lib/server/api.ts';
import { openTestDatabase } from '../database/harness.ts';
import { PASSWORD, realDatabase } from './support.ts';

const ownerId = '11111111-1111-4111-8111-111111111111';
const credentials = { login: 'ipo-owner', password: 'romanson-test-credential' };
const wallet = '0x1111111111111111111111111111111111111111';
const initial = { name: 'Private Pre-IPO', entryPrice: 50, currentPrice: 100, currency: 'CNY', fxEntry: 5, flatFeePct: 1, carryPct: 20,
  listingDate: '2026-08-19', lockupMonths: 12, yahooSymbol: '688836.SS' };
const iconPath = '/images/84365cf4-ddb2-42ed-bcca-1f84c8720aee.png';
const iconUrl = `https://ownitmarkets.com${iconPath}`;
let refund: number;
let failure: 'auth' | 'origin' | 'denied' | 'partial' | 'icons' | 'stock_missing' | undefined;
let loginCalls: number;
let stockCalls: number;
let currentPrice: number;
let deal: Record<string, unknown>;
const transport: typeof fetch = async (input, init) => {
  const url = new URL(String(input));
  if (url.hostname === 'query1.finance.yahoo.com') {
    stockCalls++;
    expect(url.pathname).toBe('/v8/finance/chart/688836.SS');
    if (failure === 'stock_missing') return new Response(null, { status: 404 });
    const tradedAt = Math.floor(Date.now() / 1000) - 10 + stockCalls;
    return Response.json({ chart: { result: [{ meta: {
      symbol: '688836.SS', instrumentType: 'EQUITY', currency: 'CNY', exchangeName: 'SHH',
      regularMarketPrice: currentPrice, regularMarketTime: tradedAt
    }, timestamp: [tradedAt], indicators: { quote: [{ close: [currentPrice] }] } }], error: null } });
  }
  if (url.hostname === 'api.frankfurter.dev') {
    return Response.json([{ base: 'USD', quote: 'CNY', rate: 5, date: new Date().toISOString().slice(0, 10) }]);
  }
  if (url.origin === 'https://api.ownitmarkets.com') {
    expect(url.pathname).toBe('/ui/opportunities');
    expect(new Headers(init?.headers).has('cookie')).toBe(false);
    return failure === 'icons' ? new Response(null, { status: 503 }) : Response.json({
      items: [{ name: 'Private (secondary)', content: { image: { src: iconPath } } }], nextOffset: null
    });
  }
  expect(url.origin).toBe('https://romansoninvest.com');
  if (url.pathname === '/ipo/api/auth') {
    loginCalls++;
    expect(init?.method).toBe('POST');
    expect(JSON.parse(String(init?.body))).toEqual({ action: 'login', ...credentials });
    if (failure === 'origin' || new Headers(init?.headers).get('origin') !== url.origin) {
      return Response.json({ code: 'origin' }, { status: 403 });
    }
    return failure === 'auth' ? Response.json({ code: 'bad_credentials' }, { status: 400 })
      : Response.json({ user: { login: credentials.login } }, { headers: { 'set-cookie': 'site_session=valid; Path=/ipo; HttpOnly' } });
  }
  expect(url.pathname).toBe('/ipo/api/db');
  expect(new Headers(init?.headers).get('cookie')).toBe('site_session=valid');
  expect(init?.method ?? 'GET').toBe('GET');
  if (url.searchParams.get('col') === 'alloc') {
    return Response.json({ docs: [['pre', { rows: [[wallet, 0, 0, 1000, refund, 1000 - refund, 'ok']] }]] });
  }
  if (url.searchParams.get('col') === 'positions') {
    if (failure === 'denied') return Response.json({}, { status: 401 });
    return Response.json(failure === 'partial' ? {} : { docs: [
      ['_wallets', { wallets: [wallet], ignored: [] }],
      ['closed', { dealId: 'sold', invested: 500 }],
      ['manual', { dealId: 'pre', invested: 250, wallet }]
    ] });
  }
  expect(url.searchParams.get('since')).toBe('{}');
  return Response.json({ out: {
    deals: [['pre', deal], ['sold', { ...initial, name: 'Closed IPO', exitPrice: 20 }]],
    'meta/market': { fxNow: 5 }
  } });
};

let db: PGlite;
let server: ReturnType<typeof createHandler>;
let cookie: string;
const post = (input: Record<string, unknown>) => server(new Request('https://portfolio.example/api', {
  method: 'POST', headers: { cookie: cookie ?? '' }, body: JSON.stringify(input)
}));
const read = async () => (await post({ action: 'read' })).json();
const save = async (account: Account, connection = credentials) => post({
  action: 'save_account', account, romansonCredentials: connection,
  expectedVersion: (await read()).version, idempotencyKey: crypto.randomUUID()
});
const account = (): Account => ({
  id: crypto.randomUUID(), ownerId, name: 'A2DAO', kind: 'a2dao', source: 'romanson', address: null,
  valuationMode: 'detailed', totalValueUsd: null, totalObservedAt: null, observationId: null,
  detailComplete: false, stale: true, archived: false, version: 0
});
const refresh = async (accountId: string) => (await post({ action: 'refresh', accountId })).json();

beforeEach(async () => {
  failure = undefined;
  refund = 200;
  loginCalls = 0;
  stockCalls = 0;
  currentPrice = 100;
  deal = initial;
  cookie = '';
  db = await openTestDatabase([ownerId]);
  server = createHandler({ password: PASSWORD }, realDatabase(db), transport);
  cookie = (await post({ action: 'sign_in', password: PASSWORD })).headers.get('set-cookie')!.split(';')[0];
});
afterEach(async () => { await db?.close(); });

it('links listed positions to one live ticker with gross value, separate fees and listing and unlock dates', async () => {
  const next = account();
  const connected = await save(next);
  expect(connected.status, await connected.clone().text()).toBe(200);
  const { state } = await connected.json();
  expect(state.positions).toHaveLength(2);
  const walletPosition = state.positions.find((row: Position) => row.quantity === '80');
  const manualPosition = state.positions.find((row: Position) => row.quantity === '25');
  expect(walletPosition).toMatchObject({ name: initial.name, source: 'romanson', instrumentId: 'yahoo:688836.SS',
    assetType: 'equity', valuationMode: 'market', currency: 'USD', entryPrice: '10', feePercent: '1', profitFeePercent: '20',
    listingDate: '2026-08-19', unlockAt: '2027-08-19T00:00:00.000Z', manualTotalValue: null, iconUrl, locked: true });
  expect(manualPosition).toMatchObject({ instrumentId: 'yahoo:688836.SS', iconUrl });
  expect(evaluatePosition(walletPosition, state.instruments, state.quotes).investment).toMatchObject({
    invested: '800', grossValue: '1600', fee: '8', profitFee: '160', netValue: '1432'
  });
  expect(evaluatePortfolio(state).valueUsd).toBe('1879.5');
  expect(stockCalls).toBe(1);
  expect(loginCalls).toBe(1);
  expect(JSON.stringify(state)).not.toContain(credentials.password);
  const backup = (await (await post({ action: 'export_json' })).json()).backup;
  expect(backup).not.toContain(credentials.password);
  expect((await (await post({ action: 'preview_import', backup: JSON.parse(backup) })).json()).preview.valid).toBe(true);
  expect((await db.query('select password_ciphertext from romanson_connections')).rows[0]).not.toMatchObject({ password_ciphertext: credentials.password });

  refund = 1000;
  failure = 'icons';
  const changed = await refresh(next.id);
  expect(changed.refresh.status).toBe('complete');
  expect(changed.state.positions.find((row: Position) => row.id === walletPosition.id)).toMatchObject({ closed: true, quantity: '0', manualTotalValue: null });
  expect(changed.state.positions.find((row: { id: string }) => row.id === manualPosition.id)).toMatchObject({ closed: false, iconUrl });
  expect(evaluatePortfolio(changed.state).valueUsd).toBe('447.5');
  expect(stockCalls).toBe(1);
});

it('keeps the gross allocation with no implied shares when the listing is scheduled and entry is unknown', async () => {
  deal = { ...initial, entryPrice: null, currentPrice: null, listingDate: '2030-01-31', lockupMonths: 1 };
  const result = await save(account());
  expect(result.status, await result.clone().text()).toBe(200);
  const { state } = await result.json();
  expect(state.positions).toEqual(expect.arrayContaining([
    expect.objectContaining({ listingDate: '2030-01-31', unlockAt: '2030-02-28T00:00:00.000Z',
      assetType: 'private', instrumentId: null, quantity: null, manualTotalValue: '800' })
  ]));
  expect(stockCalls).toBe(0);
});

it('keeps investment terms when Yahoo does not carry a listing', async () => {
  failure = 'stock_missing';
  const result = await save(account());
  expect(result.status, await result.clone().text()).toBe(200);
  const { state } = await result.json();
  expect(state.positions.find((row: Position) => row.quantity === '80')).toMatchObject({
    instrumentId: null, valuationMode: 'manual_price', manualUnitPrice: '20', entryPrice: '10',
    feePercent: '1', profitFeePercent: '20', listingDate: '2026-08-19'
  });
  expect(evaluatePortfolio(state).valueUsd).toBe('1879.5');
});

it('reprices synced shares through the same quote refresh as manually held stocks', async () => {
  const saved = await save(account());
  expect(saved.status, await saved.clone().text()).toBe(200);
  const before = (await saved.json()).state;
  await db.exec(`update quotes set data=jsonb_set(data,'{fetchedAt}',to_jsonb(now()-interval '2 minutes')) where id='yahoo:688836.SS'`);
  currentPrice = 125;
  const refreshed = await (await post({ action: 'refresh' })).json();
  expect(refreshed.refresh.status).toBe('complete');
  expect(refreshed.state.positions).toEqual(before.positions);
  expect(evaluatePortfolio(refreshed.state).valueUsd).toBe('2299.5');
});

it('keeps the last positions on an incomplete response and rejects bad credentials at connection', async () => {
  failure = 'auth';
  const rejected = await save(account());
  expect(rejected.status).toBe(422);
  expect(await rejected.json()).toMatchObject({ error: { code: 'romanson_auth' } });
  expect((await read()).state.accounts).toEqual([]);
  failure = undefined;
  const next = account();
  expect((await save(next)).status).toBe(200);
  const before = await read();
  failure = 'partial';
  const after = await refresh(next.id);
  expect(after.refresh.errors).toEqual([expect.objectContaining({ accountId: next.id, code: 'romanson_invalid_response' })]);
  expect(after.state.positions).toEqual(before.state.positions);
});

it.each([
  ['origin', 'romanson_sign_in_refused'],
  ['denied', 'romanson_positions_denied']
] as const)('reports Romanson %s without blaming the credentials', async (kind, code) => {
  failure = kind;
  const rejected = await save(account());
  expect(rejected.status).toBe(503);
  expect(await rejected.json()).toMatchObject({ error: { code } });
  expect((await read()).state.accounts).toEqual([]);
});
