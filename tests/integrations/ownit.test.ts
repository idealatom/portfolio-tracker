import type { PGlite } from '@electric-sql/pglite';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { Decimal, evaluatePortfolio, evaluatePosition, newPosition, validateImport } from '../../src/lib/domain/index.ts';
import type { Account, PortfolioData, Position } from '../../src/lib/domain/types.ts';
import { describeAccounts } from '../../src/lib/components/account-rows.ts';
import { portfolioTools } from '../../src/lib/server/agent-tools.ts';
import { createHandler } from '../../src/lib/server/api.ts';
import { openTestDatabase } from '../database/harness.ts';
import { PASSWORD, realDatabase } from './support.ts';

const ownerId = '11111111-1111-4111-8111-111111111111';
const identity = crypto.randomUUID(), email = 'owner@example.test';
const deal = crypto.randomUUID();
const icon = '/images/sinotau-light-624139b8ef8d.png';
const base = {
  opportunityId: deal, opportunityName: 'IPO', slug: 'test-ipo', token: 'USDC', chainId: 1, tokenAddress: '0x123',
  marketTicker: '9941.HK', listingMarket: 'HK', invested: '1300', refunded: '', allocation: '800', allocationExact: '800',
  pending: false, transactions: [], purchasePriceUsd: '10', flatFeeBps: 100, ownitFeeBps: 2000
};
let rows: Record<string, unknown>[], signedAs: string;
let db: PGlite, server: ReturnType<typeof createHandler>, cookie: string;
let failure: 'partial' | 'expired' | 'missing' | 'denied' | 'mismatch' | 'badcash' | 'outage' | 'bad_email' | 'wrong_deal' | undefined;
let details: string[];
let listingDate: string | null, terms: Record<string, unknown>;
let quotePrice: number, verified: number, reads: number, availableUsd: bigint;
let sessionCookie: string, rotate: boolean;
const transport: typeof fetch = async (input, init) => {
  const url = new URL(String(input));
  const headers = new Headers(init?.headers);
  expect(url.origin).toBe('https://api.ownitmarkets.com');
  expect(init?.redirect).toBe('error');
  if (url.pathname === '/auth/user/status') {
    if (headers.get('cookie') !== sessionCookie || failure === 'expired') return Response.json({ guest: true });
    const info = { email, accountId: signedAs, sessionId: 'private-id', identity: { id: signedAs } };
    if (!rotate) return Response.json(info);
    sessionCookie = 'active=rotated-session';
    rotate = false;
    return Response.json(info, { headers: { 'set-cookie': sessionCookie + '; Secure; HttpOnly; Path=/' } });
  }
  if (url.pathname === '/auth/user/magic-link') {
    if (failure === 'bad_email') return Response.json({}, { status: 422 });
    expect(JSON.parse(String(init?.body))).toEqual({ email });
    return Response.json({ sent: true }, { headers: { 'set-cookie': 'binding=private-binding; Secure; HttpOnly; Path=/auth/user/magic-link' } });
  }
  if (url.pathname === '/auth/user/magic-link/verify') {
    expect(headers.get('cookie')).toBe('binding=private-binding');
    expect(JSON.parse(String(init?.body))).toEqual({ token: 'one-time-secret' });
    verified++;
    return Response.json({}, { headers: { 'set-cookie': 'active=private-session; HttpOnly; Secure; Path=/' } });
  }
  expect(init?.method ?? 'GET').toBe('GET');
  if (url.pathname.endsWith('/market-quote')) {
    expect(headers.has('cookie')).toBe(false);
    expect(headers.has('X-OwnIt-Session')).toBe(false);
    if (failure === 'outage') return Response.json({}, { status: 502 });
    if (failure === 'missing') return Response.json({}, { status: 404 });
    return Response.json({ symbol: failure === 'mismatch' ? 'INVALID' : '9941.HK', usdPrice: quotePrice, quotedAt: new Date().toISOString() });
  }
  expect(headers.get('cookie')).toBe(sessionCookie);
  expect(headers.get('X-OwnIt-Session')).toBe('private-id');
  if (url.pathname.startsWith('/ui/opportunities/')) {
    const slug = url.pathname.split('/').at(-1)!;
    details.push(slug);
    const row = rows.find(r => r.slug === slug)!;
    return Response.json({ id: failure === 'wrong_deal' ? crypto.randomUUID() : row.opportunityId, slug,
      name: 'Different label', listingDate: row.marketTicker ? listingDate : null, content: { image: { src: icon }, ...terms } });
  }
  if (url.pathname === '/ui/account/usd-balance') return Response.json({
    investableUnits: failure === 'badcash' ? null : String(availableUsd * 10n ** 36n), withdrawableUnits: String(20n * 10n ** 36n)
  });
  expect(url.pathname).toBe('/ui/investment-history');
  if (failure === 'denied') return Response.json({}, { status: 403 });
  reads++;
  const offset = Number(url.searchParams.get('offset'));
  return Response.json({ items: rows.slice(offset, offset + 1), totalCount: rows.length + Number(failure === 'partial'),
    nextOffset: offset + 1 < rows.length ? offset + 1 : null });
};

const post = (input: Record<string, unknown>) => server(new Request('https://portfolio.example/api', {
  method: 'POST', headers: { cookie }, body: JSON.stringify(input)
}));
const read = async () => (await post({ action: 'read' })).json();
const account = (): Account => ({
  id: crypto.randomUUID(), ownerId, name: 'A2DAO', kind: 'a2dao', source: 'ownit', address: null,
  valuationMode: 'detailed', totalValueUsd: null, totalObservedAt: null, observationId: null,
  detailComplete: false, stale: true, archived: false, version: 0
});
const save = async (account: Account, ownitCredentials?: unknown) => post({
  action: 'save_account', account, ownitCredentials, expectedVersion: (await read()).version, idempotencyKey: crypto.randomUUID()
});
const start = async (a: Account) => {
  const response = await post({ action: 'send_ownit_link', accountId: a.id, email });
  expect(response.status).toBe(200);
  const result = await response.json();
  expect(result).toEqual({ requestId: expect.any(String) });
  return { ...result, link: 'https://ownitmarkets.com/auth/continue#token=one-time-secret' };
};
const connect = async (a = account()) => {
  const result = await save(a, await start(a));
  expect(result.status, await result.clone().text()).toBe(200);
  return (await result.json()).state;
};
const refresh = async (id: string) => {
  await db.exec("update ownit_connections set attempted_at = now() - interval '2 hours'");
  return (await post({ action: 'refresh', accountId: id })).json();
};
async function restart(password = PASSWORD) {
  server = createHandler({ password }, realDatabase(db), transport);
  cookie = '';
  cookie = (await post({ action: 'sign_in', password })).headers.get('set-cookie')!.split(';')[0];
}

beforeEach(async () => {
  rows = [base, { ...base, opportunityId: crypto.randomUUID(), slug: 'closed', allocationExact: '0', allocation: '0', sharesSold: '80' }];
  details = [];
  signedAs = identity;
  sessionCookie = 'active=private-session';
  rotate = false;
  failure = undefined;
  listingDate = '2026-01-15';
  terms = { keyTerms: [{ label: 'Lock-up', value: 'Full unlock' }] };
  quotePrice = 20;
  availableUsd = 25n;
  reads = verified = 0;
  db = await openTestDatabase([ownerId]);
  await restart();
});
afterEach(async () => { await db?.close(); });

it('connects by email, reads all pages, applies allocation fees once, separates cash and protects session material', async () => {
  const state = await connect();
  expect(reads).toBe(2);
  expect(details).toEqual(['test-ipo']);
  expect(state.positions).toHaveLength(2);
  const p = state.positions.find((row: Position) => row.assetType === 'equity');
  expect(new Decimal(p.entryPrice).toFixed(2)).toBe('10.10');
  expect(p.feePercent).toBeUndefined();
  expect(p).toMatchObject({ source: 'ownit', quantity: '79.2', profitFeePercent: '20', iconUrl: 'https://ownitmarkets.com' + icon,
    unlockAt: '2026-01-15T00:00:00Z', instrumentId: 'ownit:test-ipo' });
  expect(evaluatePosition(p, state.instruments, state.quotes).investment).toMatchObject({
    invested: '800', grossValue: '1584', profitFee: '156.8', netValue: '1427.2'
  });
  expect(evaluatePortfolio(state).valueUsd).toBe('1452.2');
  const backup = (await (await post({ action: 'export_json' })).json()).backup;
  const stored = await db.query('select * from ownit_connections');
  expect(stored.rows).toHaveLength(1);
  expect(JSON.stringify([state, backup, stored.rows])).not.toMatch(/private-session|one-time-secret|private-binding|private-id|owner@example/);
  expect(validateImport(JSON.parse(backup)).issues).toEqual([]);
});

it('retains stable keys through restart and partial sales, closes exits and never counts payouts twice', async () => {
  const initial = await connect();
  const id = initial.accounts[0].id;
  const p = initial.positions.find((row: Position) => row.assetType === 'equity');
  await restart();
  rows = [{ ...base, allocationExact: '400', sharesSold: '39.6', payouts: [{ amount: '150' }] }];
  const next = await refresh(id);
  expect(next.refresh.errors).toEqual([]);
  expect(next.state.positions).toHaveLength(2);
  expect(next.state.positions.find((row: Position) => row.id === p.id)).toMatchObject({ quantity: '39.6', closed: false });
  rows = [{ ...base, allocationExact: '0', allocation: '0', sharesSold: '79.2' }];
  const gone = await refresh(id);
  expect(gone.state.positions.find((row: Position) => row.id === p.id).closed).toBe(true);
  expect(evaluatePortfolio(gone.state).valueUsd).toBe('25');
  expect(verified).toBe(1);
});

it('keeps all holdings on incomplete history, expired access, wrong identity and unknown cash', async () => {
  const initial = await connect();
  const id = initial.accounts[0].id;
  for (failure of ['partial', 'denied', 'badcash', 'expired'] as const) {
    const next = await refresh(id);
    expect(next.refresh.errors[0].code).toBe(['expired', 'denied'].includes(failure) ? 'ownit_auth' : 'ownit_invalid_response');
    expect(next.state.positions).toEqual(initial.positions);
  }
  failure = undefined;
  signedAs = crypto.randomUUID();
  expect((await refresh(id)).refresh.errors[0].code).toBe('ownit_identity_changed');
  await restart(PASSWORD + ' changed');
  expect((await refresh(id)).refresh.errors[0].code).toBe('ownit_not_configured');
});

it('binds a link to one request, owner and account, and never follows the pasted URL', async () => {
  const a = account();
  const auth = await start(a);
  expect((await save(a)).status).toBe(422);
  expect((await save(account(), auth)).status).toBe(422);
  for (const link of [auth.link.replace('.com', '.com.example'), auth.link + '&change=1', 'https://ownitmarkets.com/']) {
    expect((await save(a, { ...auth, link })).status).toBe(422);
  }
  expect(verified).toBe(0);
  expect((await save(a, auth)).status).toBe(200);
  const saved = (await read()).state.accounts[0];
  expect((await save(saved, auth)).status).toBe(422);
  await restart();
  signedAs = crypto.randomUUID();
  expect((await save(saved, await start(saved))).status).toBe(409);
  expect((await read()).state.accounts[0].ownitId).toBe(identity);
});

it('disconnects and hands over the net shares without losing value or keeping the session', async () => {
  const state = await connect();
  const response = await save({ ...state.accounts[0], source: 'manual' });
  expect(response.status, await response.clone().text()).toBe(200);
  const manual = (await response.json()).state;
  expect(manual.accounts[0].ownitId).toBeUndefined();
  expect(manual.positions.every((p: Position) => p.source === 'manual')).toBe(true);
  expect(evaluatePortfolio(manual).valueUsd).toBe(evaluatePortfolio(state).valueUsd);
  expect((await db.query('select * from ownit_connections')).rows).toHaveLength(0);
});

it('refreshes USD quotes independently of the expired login and rejects a different symbol', async () => {
  const state = await connect();
  const age = () => db.exec("update quotes set data=jsonb_set(data,'{fetchedAt}',to_jsonb(now()-interval '2 hours'))");
  await age();
  failure = 'expired';
  quotePrice = 24;
  const updated = await (await post({ action: 'refresh' })).json();
  expect(updated.state.quotes.find((q: {source:string}) => q.source === 'OwnIt').price).toBe('24');
  expect(reads).toBe(2);
  await age();
  failure = 'mismatch';
  const result = await refresh(state.accounts[0].id);
  expect(result.refresh.errors[0].code).toBe('ownit_invalid_response');
  expect(result.state.quotes.find((q: {source:string}) => q.source === 'OwnIt').price).toBe('24');
});

it('separates rounds sharing a ticker and treats a private allocation as cost, not a live quote', async () => {
  rows = [base, { ...base, opportunityId: crypto.randomUUID(), slug: 'other-round', flatFeeBps: 0 },
    { ...base, opportunityId: crypto.randomUUID(), slug: 'private', marketTicker: null, purchasePriceUsd: null }];
  const state = await connect();
  expect(state.positions).toHaveLength(4);
  expect(state.positions.find((p: Position) => p.assetType === 'private')).toMatchObject({ manualTotalValue: '800', quantity: null, unlockAt: null });
  expect(state.positions.find((p: Position) => p.instrumentId === 'ownit:other-round').quantity).toBe('80');
});

it('keeps shares and average entry for an unpriced private investment without inventing returns', async () => {
  rows = [{ ...base, marketTicker: null }];
  const state = await connect();
  const p = state.positions.find((row: Position) => row.assetType === 'private');
  expect(p).toMatchObject({ quantity: '79.2', manualTotalValue: '800' });
  expect(new Decimal(p.entryPrice).toFixed(2)).toBe('10.10');
  expect(evaluatePosition(p, state.instruments, state.quotes)).toMatchObject({
    valueUsd: '800', unitPrice: null, investment: undefined
  });
});

it('does not present an unavailable quote as an entry-price valuation', async () => {
  failure = 'missing';
  const state = await connect();
  const item = evaluatePortfolio(state).items.find(p => p.assetType === 'equity');
  expect(item).toMatchObject({ priceKind: 'missing', valueUsd: null });
});

it('uses the reported cost and fixed commission, ignoring unpaid proceeds and past payouts', async () => {
  rows = [{ ...base, flatFeeTotalUsd: '5000', positionFlatFeeUsd: 40, otcPerformance: { openCostUsd: '1000' },
    pendingSale: { netUsd: '75' }, payouts: [{ amount: '150' }] }];
  const state = await connect();
  const p = state.positions.find((row: Position) => row.assetType === 'equity');
  expect(p.quantity).toBe('80');
  expect(evaluatePosition(p, state.instruments, state.quotes).investment).toMatchObject({
    invested: '1000', grossValue: '1600', fee: '40', profitFee: '112', netValue: '1448'
  });
  expect(evaluatePortfolio(state).valueUsd).toBe('1473');
  const response = await save({ ...state.accounts[0], source: 'manual' });
  expect(response.status).toBe(200);
  const manual = (await response.json()).state;
  const transferred = manual.positions.find((row: Position) => row.id === p.id);
  expect(evaluatePortfolio(manual).valueUsd).toBe('1473');
  expect(transferred).toMatchObject({ entryPrice: '12.5', feeAmount: '40', profitFeePercent: '20' });
  for (const price of ['20', '12.75', '0.25']) {
    const quotes = [{ ...state.quotes.find((q: { instrumentId: string }) => q.instrumentId === p.instrumentId), price }];
    expect(evaluatePosition(transferred, manual.instruments, quotes).investment)
      .toEqual(evaluatePosition(p, state.instruments, quotes).investment);
  }
});

it('restores a Romanson backup, keeps the last value on failed connection and replaces it exactly once', async () => {
  const backup = JSON.parse((await (await post({ action: 'export_json' })).json()).backup);
  const a = { ...account(), version: 1, source: 'romanson', romansonLogin: 'former-login', stale: false };
  backup.accounts.push(a);
  const oldId = crypto.randomUUID();
  const now = new Date().toISOString();
  backup.positions.push({ ...newPosition({ id: oldId, ownerId, accountId: a.id, name: 'IPO', assetType: 'equity',
    observedAt: now, priceObservedAt: now, quantity: '10', entryPrice: '5', manualUnitPrice: '15',
    valuationMode: 'manual_price', pool: 'legacy-id' }), source: 'romanson' });
  const imported = await post({ action: 'import_json', backup, expectedVersion: 0, idempotencyKey: 'legacy-restore' });
  expect(imported.status, await imported.clone().text()).toBe(200);
  const restored = (await imported.json()).state;
  const current = restored.accounts[0];
  expect(current).toMatchObject({ source: 'ownit', stale: true });
  expect(current).not.toHaveProperty('romansonLogin');
  expect(evaluatePortfolio(restored).valueUsd).toBe('150');
  failure = 'partial';
  expect((await save(current, await start(current))).status).toBe(503);
  expect((await read()).state.positions).toEqual(restored.positions);
  await restart();
  failure = undefined;
  const next = await connect(current);
  expect(next.accounts).toHaveLength(1);
  expect(next.accounts[0].id).toBe(current.id);
  expect(next.positions.find((p: Position) => p.pool === 'legacy-id').closed).toBe(true);
  expect(next.positions.filter((p: Position) => !p.closed)).toHaveLength(2);
  expect(evaluatePortfolio(next).valueUsd).toBe('1452.2');
  expect((await (await post({ action: 'refresh', accountId: current.id })).json()).refresh.errors[0].code).toBe('ownit_cooldown');
});

it('tracks remaining balances directly across a sale, without synthetic positions or merged rounds', async () => {
  const initial = await connect();
  const first = initial.positions.find((p: Position) => p.assetType === 'equity');
  rows = [
    { ...base, allocationExact: '400', transactions: undefined, otcPerformance: { openCostUsd: '420' } },
    { ...base, chainId: 56, allocationExact: '200' },
    { ...base, chainId: 10, allocationExact: '0', pendingSale: { netUsd: '75' } },
    { ...base, chainId: 11, pending: true }
  ];
  const { state } = await refresh(initial.accounts[0].id);
  expect(state.positions).toHaveLength(3);
  const kept = state.positions.find((p: Position) => p.id === first.id);
  expect(kept).toMatchObject({ closed: false, quantity: '39.6' });
  expect(evaluatePosition(kept, state.instruments, state.quotes).investment?.invested).toBe('420');
  expect(state.positions.find((p: Position) => p.assetType === 'cash').quantity).toBe('25');
  expect(state.positions.filter((p: Position) => p.assetType === 'equity').map((p: Position) => p.quantity).sort()).toEqual(['19.8', '39.6']);
  const original = new Decimal(evaluatePortfolio(state).valueUsd);
  availableUsd += 75n;
  const settled = await refresh(initial.accounts[0].id);
  expect(evaluatePortfolio(settled.state).valueUsd).toBe(original.plus(75).toFixed());
});

it('does not write a partial daily snapshot or new quotes after a late invalid row', async () => {
  const before = await connect();
  await db.exec("update ownit_connections set attempted_at = now() - interval '2 hours'");
  await realDatabase(db)('claim_quote_refresh', { p_source: 'fx' });
  quotePrice = 24;
  rows = [{ ...base, allocationExact: '400' }, { ...base, opportunityId: crypto.randomUUID(), slug: 'bad-round', otcPerformance: { openCostUsd: '0' } }];
  const result = await server.cron();
  expect(result).toMatchObject({ errors: [{ code: 'ownit_invalid_response' }] });
  const after = (await read()).state;
  expect(after.positions).toEqual(before.positions);
  expect(after.quotes).toEqual(before.quotes);
  expect(after.instruments).toEqual(before.instruments);
  expect((await db.query("select value_usd::text as total from snapshots where data->>'reason' = 'daily'")).rows).toEqual([{ total: '1452.2' }]);
});

it('reports a missing quote even if an earlier price exists, then clears the warning on success', async () => {
  const { accounts } = await connect();
  await db.exec("update quotes set data=jsonb_set(data,'{fetchedAt}',to_jsonb(now()-interval '2 hours'))");
  const previous = (await read()).state.quotes;
  failure = 'missing';
  const { state, refresh: report } = await refresh(accounts[0].id);
  expect(report).toMatchObject({ status: 'partial', errors: [{ code: 'ownit_price_missing', symbol: base.marketTicker }] });
  expect(state.quotes).toEqual(previous);
  const status = (state: PortfolioData, refresh: typeof report) =>
    describeAccounts(state, evaluatePortfolio(state), { refresh, walletLimit: null, syncing: null })[0].status;
  expect(status(state, report)).toMatchObject({ tone: 'warning', label: 'Quote unavailable' });
  failure = undefined;
  const fresh = await refresh(accounts[0].id);
  expect(status(fresh.state, fresh.refresh).tone).toBe('ok');
  expect(fresh.refresh.errors).toEqual([]);
});

it('connects during a quote outage and only uses the entry price after switching to Manual', async () => {
  failure = 'outage';
  const before = await connect();
  expect(verified).toBe(1);
  expect(evaluatePortfolio(before)).toMatchObject({ valueUsd: '25', quality: 'partial' });
  const response = await save({ ...before.accounts[0], source: 'manual' });
  expect(response.status).toBe(200);
  expect(evaluatePortfolio((await response.json()).state)).toMatchObject({ valueUsd: '825', quality: 'complete' });
});

it('refreshes missing logos and locks from the signed-in round once per slug, even for existing holdings', async () => {
  rows = [base, { ...base, chainId: 56 }, { ...base, slug: 'pending', pending: true }];
  terms = { image: null };
  const before = await connect();
  expect(details).toEqual(['test-ipo']);
  const previous = before.positions.find((p: Position) => p.assetType === 'equity');
  expect(previous.iconUrl).toBeUndefined();
  terms = { keyTerms: [{ label: 'Lock-up', value: '12 months' }] };
  const { state } = await refresh(before.accounts[0].id);
  expect(details).toEqual(['test-ipo', 'test-ipo']);
  expect(state.positions.find((p: Position) => p.id === previous.id)).toMatchObject({
    iconUrl: 'https://ownitmarkets.com' + icon, locked: true, unlockAt: '2027-01-15T00:00:00Z'
  });
  expect(evaluatePortfolio(state).valueUsd).toEqual(evaluatePortfolio(before).valueUsd);
  failure = 'wrong_deal';
  const invalid = await refresh(before.accounts[0].id);
  expect(invalid.refresh.errors[0].code).toBe('ownit_invalid_response');
  expect(invalid.state.positions).toEqual(state.positions);
});

it('keeps a confirmed lock undated until listing and uses calendar months only for explicit terms', async () => {
  terms = { keyTerms: [{ label: 'Lock-up', value: '12 months' }] };
  rows = [{ ...base, marketTicker: null }];
  const before = await connect();
  const accountId = before.accounts[0].id;
  const p = before.positions.find((p: Position) => p.assetType === 'private');
  expect(p).toMatchObject({ locked: true, unlockAt: null, iconUrl: 'https://ownitmarkets.com' + icon });
  rows = [base];
  const holding = async () => (await refresh(accountId)).state.positions.find((row: Position) => row.id === p.id);
  listingDate = '2099-01-01';
  expect(await holding()).toMatchObject({ locked: true, unlockAt: null });
  listingDate = '2024-02-29';
  for (const text of ['12 months', '12 months lock-up', '12 months lock-ups', '12 months from the listing date.']) {
    terms = { descriptionHtml: `<p><strong>Lock-up:</strong> ${text}</p>` };
    expect(await holding()).toMatchObject({ locked: true, unlockAt: '2025-02-28T00:00:00Z' });
  }
  terms = { keyTerms: [{ label: 'Lock-up', value: '6 months' }] };
  expect((await holding()).unlockAt).toBe('2024-08-29T00:00:00Z');
  terms = { keyTerms: [{ label: 'Lock-up', value: '12 months after purchase' }] };
  expect((await holding()).unlockAt).toBeNull();
});

it('uses dated HTML lock terms consistently after release and avoids inferring a date from conflicting terms', async () => {
  terms = { descriptionHtml: '<p><strong>Lock-up:</strong> Full unlock</p>' };
  const state = await connect();
  const now = '2026-12-12T00:00:00Z';
  const tools = portfolioTools({ portfolio: async () => ({ state, version: 1 }), call: async () => { throw Error('Unexpected mutation'); } }, 'read', () => now);
  const dto = await tools.find(tool => tool.name === 'get_portfolio')!.run({});
  expect(dto).toMatchObject({ positions: expect.arrayContaining([expect.objectContaining({ name: 'IPO', locked: false, unlockDate: '2026-01-15' })]) });
  terms.keyTerms = [{ label: 'Lock-up', value: '7-day anti-flipping policy' }];
  const next = (await refresh(state.accounts[0].id)).state;
  const changed = next.positions.find((p: Position) => p.assetType === 'equity');
  expect(changed.unlockAt).toBeNull();
  expect(changed.withdrawalRestriction).toContain('7-day anti-flipping policy');
  expect(evaluatePortfolio(next).items.find(item => item.name === 'IPO')?.availability).toBe('unknown');
});

it('waits for an announced listing date and rejects an incomplete confirmed listing', async () => {
  listingDate = '2099-01-01';
  const before = await connect();
  expect(before.quotes).toHaveLength(0);
  expect(before.positions.find((p: Position) => p.name === 'IPO')).toMatchObject({ assetType: 'private', manualTotalValue: '800' });
  listingDate = '2026-01-15';
  rows = [{ ...base, purchasePriceUsd: null }];
  const invalid = await refresh(before.accounts[0].id);
  expect(invalid.refresh.errors[0].code).toBe('ownit_invalid_response');
  expect(invalid.state.positions).toEqual(before.positions);
  listingDate = null;
  rows = [base];
  const listed = await refresh(before.accounts[0].id);
  expect(listed.state.quotes).toHaveLength(1);
});

it('distinguishes a rejected email from a bad sign-in link', async () => {
  failure = 'bad_email';
  const response = await post({ action: 'send_ownit_link', accountId: account().id, email });
  expect((await response.json()).error.code).toBe('ownit_email');
});

it('persists a verified session rotation even when the history read fails', async () => {
  const { accounts } = await connect();
  rotate = true;
  failure = 'partial';
  expect((await refresh(accounts[0].id)).refresh.errors[0].code).toBe('ownit_invalid_response');
  failure = undefined;
  await restart();
  expect((await refresh(accounts[0].id)).refresh.errors).toEqual([]);
});

it('asks for reconnection after expiry, then clears the warning as soon as the new link succeeds', async () => {
  const state = await connect();
  failure = 'expired';
  const expired = await refresh(state.accounts[0].id);
  const options = { refresh: expired.refresh, walletLimit: null, syncing: null };
  expect(describeAccounts(expired.state, evaluatePortfolio(expired.state), options)[0].connectLabel).toBe('Reconnect OwnIt');
  failure = undefined;
  await restart();
  const reconnected = await connect(expired.state.accounts[0]);
  const { refresh: latest } = await read();
  const row = describeAccounts(reconnected, evaluatePortfolio(reconnected), { ...options, refresh: latest })[0];
  expect(row.connectLabel).toBeNull();
  expect(row.status.label).toBe('Last sync successful');
});

it('restores a JSON export with the same identity and no session, then reconnects without duplicating instruments', async () => {
  await connect();
  const backup = JSON.parse((await (await post({ action: 'export_json' })).json()).backup);
  await db.close();
  db = await openTestDatabase([ownerId]);
  await restart();
  const imported = await post({ action: 'import_json', backup, expectedVersion: 0, idempotencyKey: 'restore-ownit' });
  expect(imported.status, await imported.clone().text()).toBe(200);
  const restored = (await imported.json()).state;
  const a = restored.accounts[0];
  expect(a.ownitId).toBe(identity);
  expect((await refresh(a.id)).refresh.errors[0].code).toBe('ownit_not_configured');
  const next = await connect(a);
  expect(next.instruments).toHaveLength(1);
  expect(next.positions.map((p: Position) => p.id).sort()).toEqual(restored.positions.map((p: Position) => p.id).sort());
  expect(evaluatePortfolio(next).valueUsd).toBe('1452.2');
});

it('persists rotated cookies across restarts and refuses a stale refresh overwriting a newer session', async () => {
  const state = await connect();
  const accountId = state.accounts[0].id;
  const ciphertext = async () => (await db.query<{session_ciphertext: string}>('select session_ciphertext from ownit_connections')).rows[0].session_ciphertext;
  const original = await ciphertext();
  rotate = true;
  expect((await refresh(accountId)).refresh.errors).toEqual([]);
  const updated = await ciphertext();
  expect(updated).not.toBe(original);
  await realDatabase(db)('rotate_ownit_session', { p_owner_id: ownerId, p_account_id: accountId, p_previous: original, p_next: 'stale' });
  expect(await ciphertext()).toBe(updated);
  await restart();
  const next = await refresh(accountId);
  expect(next.refresh.errors).toEqual([]);
  expect(JSON.stringify(next)).not.toContain('rotated-session');
  expect(verified).toBe(1);
});
