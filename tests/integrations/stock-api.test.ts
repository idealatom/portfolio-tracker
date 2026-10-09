import { describe, expect, it } from 'vitest';
import { createHandler, type StoredPortfolio } from '../../src/lib/server/api.ts';
import { fetchStock } from '../../src/lib/server/stocks.ts';

const owner = '11111111-1111-4111-8111-111111111111';
const config = { supabaseUrl: 'https://project.supabase.co', anonKey: 'public', serviceRoleKey: 'private', allowedOrigin: 'https://portfolio.example', cronSecret: 'cron' };
const chart = () => ({ chart: { result: [{ meta: { symbol: 'AAPL', longName: 'Apple Inc.', exchangeName: 'NMS', instrumentType: 'EQUITY', currency: 'USD', regularMarketPrice: 150, regularMarketTime: Math.floor(Date.now() / 1000) - 3600 } }], error: null } });

function harness(options: { active?: boolean; authStatus?: number; providerStatus?: number; current?: StoredPortfolio } = {}) {
  const current = options.current ?? { accounts: [], positions: [], instruments: [], quotes: [], observations: [], snapshots: [], settings: { timezone: 'UTC', observationStartedAt: null }, version: 0 };
  const writes: { name: string; body: Record<string, unknown>; headers: Headers }[] = [];
  let providerCalls = 0;
  const handler = createHandler(config, async (input, init) => {
    const url = new URL(String(input));
    if (url.hostname === 'query1.finance.yahoo.com') {
      providerCalls++;
      return options.providerStatus ? new Response('private response', { status: options.providerStatus })
        : Response.json(url.pathname.includes('search') ? { quotes: [{ symbol: 'AAPL', longname: 'Apple Inc.', quoteType: 'EQUITY', exchDisp: 'NASDAQ' }] } : chart());
    }
    const name = url.pathname.split('/').at(-1)!;
    if (name === 'user') return Response.json({ id: owner }, { status: options.authStatus ?? 200 });
    if (name === 'get_profile') return Response.json({ activated: options.active ?? true, isOperator: false });
    if (name === 'get_portfolio') return Response.json(current);
    writes.push({ name, body: JSON.parse(String(init?.body)), headers: new Headers(init?.headers) });
    return Response.json(null);
  });
  return { current, writes, providerCalls: () => providerCalls,
    call: (body: Record<string, unknown>, authorization = 'Bearer token') => handler(new Request('https://edge.example', { method: 'POST', headers: { authorization }, body: JSON.stringify(body) })) };
}

describe('authenticated stock operations', () => {
  it.each(['search_stocks', 'stock_quote'])('blocks anonymous, expired and inactive callers before %s requests', async (action) => {
    for (const options of [{ authorization: '' }, { authStatus: 401 }, { active: false }]) {
      const h = harness(options);
      const response = await h.call({ action, query: 'Apple', symbol: 'AAPL' }, 'authorization' in options ? options.authorization : undefined);
      expect([401, 403]).toContain(response.status);
      expect(h.providerCalls()).toBe(0);
      expect(h.writes).toHaveLength(0);
    }
  });

  it('returns search results without writing portfolio data', async () => {
    const h = harness();
    const response = await h.call({ action: 'search_stocks', query: 'Apple' });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ stocks: [{ symbol: 'AAPL', name: 'Apple Inc.', exchange: 'NASDAQ', assetType: 'equity' }] });
    expect(h.writes).toHaveLength(0);
  });

  it('stores only canonical provider prices with service credentials and creates no snapshot', async () => {
    const h = harness();
    const response = await h.call({ action: 'stock_quote', symbol: 'AAPL', quote: { price: '999999' }, instrument: { currency: 'EUR' } });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ instrument: { id: 'yahoo:AAPL', currency: 'USD' }, quote: { price: '150', currency: 'USD' } });
    expect(h.writes.map(write => write.name)).toEqual(['store_quotes']);
    expect(h.writes[0].headers.get('apikey')).toBe('private');
    expect(h.writes[0].body).toMatchObject({ p_instruments: [{ id: 'yahoo:AAPL' }], p_quotes: [{ price: '150' }] });
  });

  it('returns the saved newer quote instead of regressing its price or timestamps', async () => {
    const h = harness();
    const fetched = await fetchStock('AAPL', async () => Response.json(chart()));
    h.current.instruments.push(fetched.instrument);
    const newer = { ...fetched.quote, price: '170', observedAt: new Date(Date.now() - 1000).toISOString() };
    h.current.quotes.push(newer);
    const response = await h.call({ action: 'stock_quote', symbol: 'AAPL' });
    expect(response.status).toBe(200);
    expect((await response.json()).quote).toEqual(newer);
    expect(h.writes).toHaveLength(0);
  });

  it('publishes only provider metadata when a private restored instrument has the same identity', async () => {
    const h = harness();
    const { instrument } = await fetchStock('AAPL', async () => Response.json(chart()));
    const privateInstrument = { ...instrument, name: 'Private inheritance holding', provider: 'Private provider label', iconUrl: 'https://private.example/secret.png' };
    h.current.instruments.push(privateInstrument);
    const response = await h.call({ action: 'stock_quote', symbol: 'AAPL' });
    expect(response.status).toBe(200);
    expect((await response.json()).instrument).toEqual(instrument);
    expect(h.writes[0].body.p_instruments).toEqual([instrument]);
    expect(h.current.instruments[0]).toEqual(privateInstrument);
  });

  it('refuses changed instrument identity before writing a quote', async () => {
    const h = harness();
    const { instrument } = await fetchStock('AAPL', async () => Response.json(chart()));
    h.current.instruments.push({ ...instrument, currency: 'EUR' });
    const response = await h.call({ action: 'stock_quote', symbol: 'AAPL' });
    expect(response.status).toBe(409);
    expect((await response.json()).error.code).toBe('stock_identity_changed');
    expect(h.writes).toHaveLength(0);
  });

  it.each([{ action: 'search_stocks', query: 123 }, { action: 'stock_quote', symbol: null }])('rejects malformed stock input %j', async (input) => {
    const h = harness();
    expect((await h.call(input)).status).toBe(400);
    expect(h.providerCalls()).toBe(0);
  });

  it.each([[429, 429], [500, 503], [404, 404]])('handles provider HTTP %s safely', async (providerStatus, status) => {
    const h = harness({ providerStatus });
    const response = await h.call({ action: 'stock_quote', symbol: 'AAPL' });
    expect(response.status).toBe(status);
    const body = await response.text();
    expect(body).not.toContain('private response');
    expect(body).toContain('message');
    expect(h.writes).toHaveLength(0);
  });
});
