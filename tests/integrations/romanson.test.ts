import type { PGlite } from '@electric-sql/pglite';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { evaluatePortfolio } from '../../src/lib/domain/valuation.ts';
import type { Account } from '../../src/lib/domain/types.ts';
import { createHandler } from '../../src/lib/server/api.ts';
import { openTestDatabase } from '../database/harness.ts';
import { PASSWORD, realDatabase } from './support.ts';

const ownerId = '11111111-1111-4111-8111-111111111111';
const credentials = { login: 'ipo-owner', password: 'romanson-test-credential' };
const wallet = '0x1111111111111111111111111111111111111111';
const initial = { name: 'Private Pre-IPO', entryPrice: 10, currentPrice: 20, currency: 'USD', flatFeePct: 1, carryPct: 20 };
const iconPath = '/images/84365cf4-ddb2-42ed-bcca-1f84c8720aee.png';
const iconUrl = `https://ownitmarkets.com${iconPath}`;
let refund: number;
let failure: 'auth' | 'origin' | 'denied' | 'partial' | 'icons' | undefined;
let loginCalls: number;
const transport: typeof fetch = async (input, init) => {
  const url = new URL(String(input));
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
    deals: [['pre', initial], ['sold', { ...initial, name: 'Closed IPO', exitPrice: 20 }]],
    'meta/market': {}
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
  cookie = '';
  db = await openTestDatabase([ownerId]);
  server = createHandler({ password: PASSWORD }, realDatabase(db), transport);
  cookie = (await post({ action: 'sign_in', password: PASSWORD })).headers.get('set-cookie')!.split(';')[0];
});
afterEach(async () => { await db?.close(); });

it('connects with current positions and removes a fully refunded position on sync', async () => {
  const next = account();
  const connected = await save(next);
  expect(connected.status, await connected.clone().text()).toBe(200);
  const { state } = await connected.json();
  expect(state.positions).toHaveLength(2);
  expect(state.positions).toEqual(expect.arrayContaining([
    expect.objectContaining({ name: initial.name, source: 'romanson', manualTotalValue: '1427.2', iconUrl, locked: true }),
    expect.objectContaining({ name: initial.name, source: 'romanson', manualTotalValue: '446', iconUrl })
  ]));
  expect(evaluatePortfolio(state).valueUsd).toBe('1873.2');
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
  const walletPosition = state.positions.find((row: { manualTotalValue: string }) => row.manualTotalValue === '1427.2');
  const manualPosition = state.positions.find((row: { manualTotalValue: string }) => row.manualTotalValue === '446');
  expect(changed.state.positions.find((row: { id: string }) => row.id === walletPosition.id).closed).toBe(true);
  expect(changed.state.positions.find((row: { id: string }) => row.id === manualPosition.id)).toMatchObject({ closed: false, iconUrl });
  expect(evaluatePortfolio(changed.state).valueUsd).toBe('446');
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
