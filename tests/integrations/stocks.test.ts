import { describe, expect, it } from 'vitest';
import { fetchStock, searchStocks } from '../../src/lib/server/stocks.ts';
import { SourceError } from '../../src/lib/server/sources.ts';

const now = new Date('2026-10-09T21:00:00.000Z');
const meta = {
  symbol: 'AAPL', longName: 'Apple Inc.', exchangeName: 'NMS', instrumentType: 'EQUITY',
  currency: 'USD', regularMarketPrice: 336.64, regularMarketTime: Date.parse('2026-10-09T20:00:00.000Z') / 1000
};
const reply = (body: unknown): typeof fetch => async () => Response.json(body);
const chart = (overrides: Record<string, unknown> = {}) => reply({ chart: { result: [{ meta: { ...meta, ...overrides } }], error: null } });
/** Yahoo's current or next regular session, which lasts six and a half hours. */
const session = (start: string) => ({ regular: { start: Date.parse(start) / 1000, end: Date.parse(start) / 1000 + 23_400 } });

describe('stock quotes', () => {
  it('identifies the app when the provider rejects the runtime default User-Agent', async () => {
    const provider: typeof fetch = async (_input, init) => new Headers(init?.headers).get('user-agent')
      ? chart()(_input, init) : new Response('', { status: 429 });
    expect((await fetchStock('AAPL', provider, now)).quote.price).toBe('336.64');
  });

  it('uses the listing identity and actual market timestamp for a delayed quote', async () => {
    const { instrument, quote } = await fetchStock(' aapl ', chart(), now);
    expect(instrument).toMatchObject({ id: 'yahoo:AAPL', symbol: 'AAPL', name: 'Apple Inc.', exchange: 'NMS',
      provider: 'yahoo', providerId: 'AAPL', assetType: 'equity', currency: 'USD', quoteUnitFactor: '1' });
    expect(quote).toMatchObject({ instrumentId: instrument.id, currency: 'USD', price: '336.64', source: 'Yahoo Finance',
      kind: 'delayed', observedAt: '2026-10-09T20:00:00.000Z', fetchedAt: now.toISOString(), stale: false });
  });

  it.each([['GBp', 'GBP'], ['ZAc', 'ZAR'], ['ILA', 'ILS']])('converts %s minor units to %s once', async (providerCurrency, currency) => {
    const { instrument, quote } = await fetchStock('VOD.L', chart({ symbol: 'VOD.L', currency: providerCurrency, regularMarketPrice: 118.35 }), now);
    expect(instrument).toMatchObject({ id: 'yahoo:VOD.L', providerId: 'VOD.L', currency, quoteUnitFactor: '1' });
    expect(quote).toMatchObject({ currency, price: '1.1835' });
  });

  it.each(['ETF', 'MUTUALFUND'])('accepts a %s as a fund', async (instrumentType) => {
    const { instrument } = await fetchStock('AAPL', chart({ instrumentType }), now);
    expect(instrument.assetType).toBe('fund');
  });

  it('keeps the actual age of an old quote', async () => {
    const timestamp = Date.parse('2026-10-07T20:00:00.000Z') / 1000;
    const { quote } = await fetchStock('AAPL', chart({ regularMarketTime: timestamp, currentTradingPeriod: session('2026-10-09T13:30:00Z') }), now);
    expect(quote).toMatchObject({ observedAt: '2026-10-07T20:00:00.000Z', stale: true });
  });

  describe('while the market is closed', () => {
    const fridayClose = Date.parse('2026-11-13T21:00:00.000Z') / 1000;
    const monday = session('2026-11-16T14:30:00Z');

    it.each([
      ['on Monday before the open', '2026-11-16T09:29:00Z', false],
      ['in the first hour of trading', '2026-11-16T15:00:00Z', false],
      ['an hour into trading without a new price', '2026-11-16T15:30:00Z', true]
    ])('judges the Friday close %s', async (_when, at, stale) => {
      const { quote } = await fetchStock('AAPL', chart({ regularMarketTime: fridayClose, currentTradingPeriod: monday }), new Date(at));
      expect(quote).toMatchObject({ observedAt: '2026-11-13T21:00:00.000Z', stale });
    });

    it('accepts Friday’s close over the weekend while Yahoo still reports Friday’s session', async () => {
      const { quote } = await fetchStock('AAPL', chart({ regularMarketTime: fridayClose, currentTradingPeriod: session('2026-11-13T14:30:00Z') }), new Date('2026-11-15T22:00:00Z'));
      expect(quote.stale).toBe(false);
    });

    it.each([
      [{}, '2026-11-16T15:30:00Z', false], [{ currentTradingPeriod: null }, '2026-11-17T20:00:00Z', false],
      [{ currentTradingPeriod: { regular: { start: '1763303400' } } }, '2026-11-18T00:00:00Z', true]
    ])('allows a long weekend without a usable session: %j at %s', async (overrides, at, stale) => {
      const { quote } = await fetchStock('AAPL', chart({ regularMarketTime: fridayClose, ...overrides }), new Date(at));
      expect(quote.stale).toBe(stale);
    });
  });

  it.each([
    { symbol: 'MSFT' }, { symbol: undefined }, { currency: 'XYZ' }, { currency: 'BTC' }, { currency: undefined },
    { exchangeName: undefined }, { exchangeName: null }, { exchangeName: ' ' },
    { instrumentType: 'CRYPTOCURRENCY' }, { instrumentType: undefined }, { regularMarketTime: undefined },
    { regularMarketTime: 0 }, { regularMarketTime: -1 }, { regularMarketTime: '1791576000' },
    { regularMarketTime: now.getTime() / 1000 + 1 }, { regularMarketTime: 1e20 },
    { regularMarketPrice: 0 }, { regularMarketPrice: -1 }, { regularMarketPrice: null },
    { regularMarketPrice: 'Infinity' }, { regularMarketPrice: 'NaN' }, { regularMarketPrice: '1e999' },
    { regularMarketPrice: '12bad' }, { regularMarketPrice: true }
  ])('rejects an unusable quote: %j', async (overrides) => {
    await expect(fetchStock('AAPL', chart(overrides), now)).rejects.toBeInstanceOf(SourceError);
  });

  it.each([null, [], {}, { chart: {} }, { chart: { result: [] } }, { chart: { result: [{ meta }] , error: { code: 'Not Found' } } }])('rejects malformed chart responses: %j', async (body) => {
    await expect(fetchStock('AAPL', reply(body), now)).rejects.toBeInstanceOf(SourceError);
  });

  it.each(['', 'http://evil.example', '../../admin', 'A'.repeat(65)])('rejects an invalid symbol before requesting it', async (symbol) => {
    let requested = false;
    await expect(fetchStock(symbol, async () => { requested = true; return Response.json({}); }, now)).rejects.toBeInstanceOf(SourceError);
    expect(requested).toBe(false);
  });
});

describe('stock search', () => {
  it('returns equities and funds with exchange identity, excludes other assets and duplicate listings', async () => {
    const results = await searchStocks('apple', reply({ quotes: [
      { symbol: 'AAPL', longname: 'Apple Inc.', exchDisp: 'NASDAQ', quoteType: 'EQUITY' },
      { symbol: 'AAPL', shortname: 'Duplicate', exchange: 'NMS', quoteType: 'EQUITY' },
      { symbol: 'VUSA.L', shortname: 'Vanguard S&P 500', exchange: 'LSE', quoteType: 'ETF' },
      { symbol: 'VFIAX', shortname: 'Vanguard 500', exchange: 'NAS', quoteType: 'MUTUALFUND' },
      { symbol: 'BTC-USD', shortname: 'Bitcoin', quoteType: 'CRYPTOCURRENCY' },
      { symbol: '^GSPC', shortname: 'S&P 500', quoteType: 'INDEX' },
      { symbol: 'INVALID', quoteType: 'FUTURE' }, { symbol: '../bad', quoteType: 'EQUITY' }, null
    ] }));
    expect(results).toEqual([
      { symbol: 'AAPL', name: 'Apple Inc.', exchange: 'NASDAQ', assetType: 'equity' },
      { symbol: 'VUSA.L', name: 'Vanguard S&P 500', exchange: 'LSE', assetType: 'fund' },
      { symbol: 'VFIAX', name: 'Vanguard 500', exchange: 'NAS', assetType: 'fund' }
    ]);
  });

  it('escapes the trimmed query and confines the request to the fixed provider with a timeout', async () => {
    let requestUrl = '';
    let options: RequestInit | undefined;
    await searchStocks('  Apple & Co  ', async (url, init) => { requestUrl = String(url); options = init; return Response.json({ quotes: [] }); });
    const url = new URL(requestUrl);
    expect(url.origin).toBe('https://query1.finance.yahoo.com');
    expect(url.searchParams.get('q')).toBe('Apple & Co');
    expect(options?.redirect).toBe('error');
    expect(options?.signal).toBeInstanceOf(AbortSignal);
  });

  it('avoids provider calls for blank or oversized queries', async () => {
    let requested = false;
    const fetchImpl: typeof fetch = async () => { requested = true; return Response.json({}); };
    expect(await searchStocks('  ', fetchImpl)).toEqual([]);
    await expect(searchStocks('A'.repeat(101), fetchImpl)).rejects.toBeInstanceOf(SourceError);
    expect(requested).toBe(false);
  });

  it.each([null, [], {}, { quotes: {} }])('rejects malformed search responses: %j', async (body) => {
    await expect(searchStocks('AAPL', reply(body))).rejects.toBeInstanceOf(SourceError);
  });
});

describe('stock provider failures', () => {
  it('reports rate limits with Retry-After and cancels rejected responses', async () => {
    let cancelled = false;
    const fetchImpl: typeof fetch = async () => new Response(new ReadableStream({ cancel() { cancelled = true; } }), { status: 429, headers: { 'retry-after': '120' } });
    await expect(fetchStock('AAPL', fetchImpl, now)).rejects.toMatchObject({ code: 'stock_rate_limited', retryAfter: '2026-10-09T21:02:00.000Z' });
    expect(cancelled).toBe(true);
  });

  it.each([401, 403, 404, 500, 503])('returns a source error for HTTP %s', async (status) => {
    await expect(fetchStock('AAPL', async () => new Response('', { status }), now)).rejects.toBeInstanceOf(SourceError);
  });

  it('returns a source error for network failure and invalid JSON', async () => {
    await expect(searchStocks('AAPL', async () => { throw new TypeError('fetch failed'); })).rejects.toMatchObject({ code: 'stock_unavailable' });
    await expect(fetchStock('AAPL', async () => new Response('<html>blocked</html>'), now)).rejects.toMatchObject({ code: 'stock_invalid_response' });
  });

  it('bounds and cancels oversized response bodies', async () => {
    let cancelled = false;
    const fetchImpl: typeof fetch = async () => new Response(new ReadableStream({
      start(controller) { controller.enqueue(new TextEncoder().encode('x'.repeat(1_000_001))); },
      cancel() { cancelled = true; }
    }));
    await expect(fetchStock('AAPL', fetchImpl, now)).rejects.toMatchObject({ code: 'stock_invalid_response' });
    expect(cancelled).toBe(true);
  });
});
