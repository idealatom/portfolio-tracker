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
let failure: 'auth' | 'origin' | 'denied' | 'partial' | 'icons' | 'stock_missing' | 'stock_busy' | 'listing_currency' | undefined;
let loginCalls: number;
let stockCalls: number;
let currentPrice: number;
let deal: Record<string, unknown>;
let remoteLogin: string;
let docs: () => unknown[];
let allocation: () => unknown[];
let catalog: () => unknown[];
const transport: typeof fetch = async (input, init) => {
  const url = new URL(String(input));
  if (url.hostname === 'query1.finance.yahoo.com') {
    stockCalls++;
    expect(url.pathname).toBe('/v8/finance/chart/688836.SS');
    if (failure === 'stock_missing') return new Response(null, { status: 404 });
    if (failure === 'stock_busy') return new Response(null, { status: 429 });
    const tradedAt = Math.floor(Date.now() / 1000) - 10 + stockCalls;
    return Response.json({ chart: { result: [{ meta: {
      symbol: '688836.SS', instrumentType: 'EQUITY', currency: failure === 'listing_currency' ? 'HKD' : 'CNY', exchangeName: 'SHH',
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
      : Response.json({ user: { login: remoteLogin } }, { headers: { 'set-cookie': 'site_session=valid; Path=/ipo; HttpOnly' } });
  }
  expect(url.pathname).toBe('/ipo/api/db');
  expect(new Headers(init?.headers).get('cookie')).toBe('site_session=valid');
  expect(init?.method ?? 'GET').toBe('GET');
  if (url.searchParams.get('col') === 'alloc') return Response.json({ docs: allocation() });
  if (url.searchParams.get('col') === 'positions') {
    if (failure === 'denied') return Response.json({}, { status: 401 });
    return Response.json(failure === 'partial' ? {} : { docs: docs() });
  }
  expect(url.searchParams.get('since')).toBe('{}');
  return Response.json({ out: { deals: catalog(), 'meta/market': { fxNow: 5 } } });
};
const savedRows = () => [
  ['_wallets', { wallets: [wallet], ignored: [] }],
  ['closed', { dealId: 'sold', invested: 500 }],
  ['manual', { dealId: 'pre', invested: 250, wallet }]
];

let db: PGlite;
let server: ReturnType<typeof createHandler>;
let cookie: string;
const post = (input: Record<string, unknown>) => server(new Request('https://portfolio.example/api', {
  method: 'POST', headers: { cookie: cookie ?? '' }, body: JSON.stringify(input)
}));
const read = async () => (await post({ action: 'read' })).json();
const save = async (account: Account, connection: typeof credentials | null = credentials) => post({
  action: 'save_account', account, ...(connection ? { romansonCredentials: connection } : {}),
  expectedVersion: (await read()).version, idempotencyKey: crypto.randomUUID()
});
const allowSync = () => db.exec("update romanson_connections set attempted_at = now() - interval '2 hours'");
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
  remoteLogin = credentials.login;
  docs = savedRows;
  allocation = () => [['pre', { rows: [[wallet, 0, 0, 1000, refund, 1000 - refund, 'ok']] }]];
  catalog = () => [['pre', deal], ['sold', { ...initial, name: 'Closed IPO', exitPrice: 20 }]];
  cookie = '';
  db = await openTestDatabase([ownerId]);
  server = createHandler({ password: PASSWORD }, realDatabase(db), transport);
  cookie = (await post({ action: 'sign_in', password: PASSWORD })).headers.get('set-cookie')!.split(';')[0];
});
afterEach(async () => { await db?.close(); });

it('links listed positions to one live ticker with gross value, separate fees and an unlock date from the listing', async () => {
  const next = account();
  const connected = await save(next);
  expect(connected.status, await connected.clone().text()).toBe(200);
  const { state } = await connected.json();
  expect(state.positions).toHaveLength(2);
  const walletPosition = state.positions.find((row: Position) => row.quantity === '80');
  const manualPosition = state.positions.find((row: Position) => row.quantity === '25');
  expect(walletPosition).toMatchObject({ name: initial.name, source: 'romanson', instrumentId: 'yahoo:688836.SS',
    assetType: 'equity', valuationMode: 'market', currency: 'USD', entryPrice: '10', feePercent: '1', profitFeePercent: '20',
    unlockAt: '2027-08-19T00:00:00.000Z', manualTotalValue: null, iconUrl, locked: true });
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
    expect.objectContaining({ unlockAt: '2030-02-28T00:00:00.000Z',
      assetType: 'private', instrumentId: null, quantity: null, manualTotalValue: '800' })
  ]));
  expect(stockCalls).toBe(0);
});

it('values a position at what was invested until it lists, with commissions from listing', async () => {
  deal = { ...initial, listingDate: null, yahooSymbol: null };
  const result = await save(account());
  expect(result.status, await result.clone().text()).toBe(200);
  const { state } = await result.json();
  const position = state.positions.find((row: Position) => row.quantity === '80');
  expect(position).toMatchObject({ valuationMode: 'manual_price', manualUnitPrice: '10', entryPrice: '10' });
  expect(evaluatePosition(position, state.instruments, state.quotes).investment).toMatchObject({ invested: '800', netValue: '800', roiPercent: '0' });
  expect(evaluatePortfolio(state).valueUsd).toBe('1050');
});

it('keeps investment terms when Yahoo does not carry a listing', async () => {
  failure = 'stock_missing';
  const result = await save(account());
  expect(result.status, await result.clone().text()).toBe(200);
  const { state } = await result.json();
  expect(state.positions.find((row: Position) => row.quantity === '80')).toMatchObject({
    instrumentId: null, valuationMode: 'manual_price', manualUnitPrice: '20', entryPrice: '10',
    feePercent: '1', profitFeePercent: '20'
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

it('skips finished rows without their deal and refuses an active row whose deal is gone', async () => {
  docs = () => [...savedRows(),
    ['received', { dealId: 'gone', invested: 300, receivedDate: '2026-10-01' }],
    ['exited', { dealId: 'gone', invested: 300, exitPriceOverride: 12 }]];
  const next = account();
  const connected = await save(next);
  expect(connected.status, await connected.clone().text()).toBe(200);
  const before = await read();
  expect(before.state.positions).toHaveLength(2);
  docs = () => [...savedRows(), ['orphan', { dealId: 'gone', invested: 300 }]];
  await allowSync();
  const after = await refresh(next.id);
  expect(after.refresh.errors).toEqual([expect.objectContaining({ accountId: next.id, code: 'romanson_invalid_response' })]);
  expect(after.state.positions).toEqual(before.state.positions);
});

it('applies linked-wallet allocations the way Romanson’s investment page does', async () => {
  const [kept, hidden, ignored] = ['2', '3', '4'].map(digit => `0x${digit.repeat(40)}`);
  docs = () => [
    ['_wallets', { wallets: [kept, hidden, ignored], ignored: [`w-${ignored}-pre`] }],
    // The amount was corrected by hand and stays; the untouched refund follows the new allocation.
    [`w-${kept}-pre`, { dealId: 'pre', wallet: kept, invested: 900, refund: 200, onchain: { invested: 1000, refund: 200 } }],
    // A row entered by hand for a deal keeps new wallet rows for that deal out.
    ['hand', { dealId: 'later', invested: 300 }]
  ];
  allocation = () => [
    ['pre', { rows: [[kept, 0, 0, 1000, 0, 700, 'ok'], [hidden, 0, 0, 1000, 0, null, 'hidden'], [ignored, 0, 0, 500, 0, 500, 'ok']] }],
    ['later', { rows: [[kept, 0, 0, 400, 0, 400, 'ok']] }]
  ];
  catalog = () => [['pre', deal], ['later', { ...initial, name: 'Later Pre-IPO', listingDate: null, yahooSymbol: null }]];
  const connected = await save(account());
  expect(connected.status, await connected.clone().text()).toBe(200);
  const shares = Object.fromEntries((await connected.json()).state.positions.map((row: Position) => [row.pool, row.quantity]));
  expect(shares).toEqual({ [`w-${kept}-pre`]: '60', [`w-${hidden}-pre`]: '100', hand: '30' });
});

it('keeps Romanson’s price and names the ticker while Yahoo cannot confirm a listing', async () => {
  failure = 'stock_busy';
  const next = account();
  const connected = await save(next);
  expect(connected.status, await connected.clone().text()).toBe(200);
  const unlinked = (await connected.json()).state.positions.find((row: Position) => row.quantity === '80');
  expect(unlinked).toMatchObject({ instrumentId: null, assetType: 'private', valuationMode: 'manual_price', manualUnitPrice: '20' });
  const reported = await refresh(next.id);
  expect(reported.refresh.errors).toEqual([expect.objectContaining({
    source: 'equity', code: 'stock_rate_limited', symbol: '688836.SS', message: expect.stringContaining('688836.SS')
  })]);
  failure = undefined;
  await allowSync();
  const linked = await refresh(next.id);
  expect(linked.refresh.errors).toEqual([]);
  expect(linked.state.positions.find((row: Position) => row.id === unlinked.id)).toMatchObject({
    instrumentId: 'yahoo:688836.SS', assetType: 'equity', valuationMode: 'market'
  });
});

it('does not link a ticker that Yahoo quotes in another currency than Romanson', async () => {
  failure = 'listing_currency';
  const next = account();
  expect((await save(next)).status).toBe(200);
  const result = await refresh(next.id);
  expect(result.refresh.errors).toEqual([expect.objectContaining({ code: 'stock_listing_mismatch', symbol: '688836.SS' })]);
  expect(result.state.positions.filter((row: Position) => row.instrumentId !== null)).toEqual([]);
  expect(result.state.instruments).not.toContainEqual(expect.objectContaining({ symbol: '688836.SS' }));
});

it('flags a listed position Romanson has no current price for instead of passing its entry price off as current', async () => {
  failure = 'stock_missing';
  deal = { ...initial, currentPrice: null };
  const next = account();
  expect((await save(next)).status).toBe(200);
  const result = await refresh(next.id);
  expect(result.refresh.errors).toEqual([expect.objectContaining({ accountId: next.id, code: 'romanson_price_missing' })]);
  expect(result.state.positions.find((row: Position) => row.quantity === '80')).toMatchObject({
    valuationMode: 'manual_price', manualUnitPrice: '10', entryPrice: '10'
  });
});

it('ties a connection to one login, cools down manual syncs and forgets the password once sync is off', async () => {
  const next = account();
  expect((await save(next)).status).toBe(200);
  expect(await (await save({ ...account(), name: 'Same login' })).json()).toMatchObject({ error: { code: 'ROMANSON_ALREADY_CONNECTED' } });

  expect((await refresh(next.id)).refresh.errors).toEqual([]);
  expect((await refresh(next.id)).refresh.errors).toEqual([expect.objectContaining({ code: 'romanson_cooldown', retryAfter: expect.any(String) })]);

  remoteLogin = 'someone-else';
  const connected = (await read()).state.accounts.find((row: Account) => row.id === next.id);
  const swapped = await save(connected);
  expect(swapped.status).toBe(409);
  expect(await swapped.json()).toMatchObject({ error: { code: 'ROMANSON_ACCOUNT_MISMATCH' } });
  remoteLogin = credentials.login;

  // The password is sealed with the instance password, so a new instance password asks for it again.
  server = createHandler({ password: `${PASSWORD} rotated` }, realDatabase(db), transport);
  cookie = (await post({ action: 'sign_in', password: `${PASSWORD} rotated` })).headers.get('set-cookie')!.split(';')[0];
  await allowSync();
  expect((await refresh(next.id)).refresh.errors).toEqual([expect.objectContaining({ accountId: next.id, code: 'romanson_not_configured' })]);

  const manual = await save({ ...connected, source: 'manual' }, null);
  expect(manual.status, await manual.clone().text()).toBe(200);
  const { state } = await manual.json();
  expect(state.accounts.find((row: Account) => row.id === next.id)).not.toHaveProperty('romansonLogin');
  expect(state.positions.filter((row: Position) => !row.closed).every((row: Position) => row.source === 'manual')).toBe(true);
  expect((await db.query('select account_id from romanson_connections')).rows).toEqual([]);
});
