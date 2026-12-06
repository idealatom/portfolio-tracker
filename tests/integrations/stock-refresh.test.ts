import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Instrument, Position, Quote } from '../../src/lib/domain/types.ts';
import type { StoredPortfolio } from '../../src/lib/server/types.ts';
import type { Database } from '../../src/lib/server/database.ts';
import { runRefresh } from '../../src/lib/server/refresh.ts';
import { PASSWORD } from './support.ts';
import { cloudflareRenderer } from '../../src/lib/server/renderer.ts';

const owner = '11111111-1111-4111-8111-111111111111';
const accountId = '22222222-2222-4222-8222-222222222222';
const now = '2026-10-10T12:00:00.000Z';
const config = { password: PASSWORD };
const instrument = (symbol: string): Instrument => ({ id: `yahoo:${symbol}`, assetType: 'equity', name: symbol, symbol, currency: 'USD', quoteUnitFactor: '1', provider: 'yahoo', providerId: symbol, exchange: 'NMS', isin: null, chainId: null, contractAddress: null, native: false, iconUrl: null });

function harness(symbols = ['AAPL'], provider?: typeof fetch, portfolioOwner = owner) {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(now);
  const saved: StoredPortfolio = {
    accounts: [{ id: accountId, ownerId: portfolioOwner, name: 'Broker', kind: 'broker', address: null, valuationMode: 'detailed', source: 'manual', totalValueUsd: null, totalObservedAt: null, observationId: null, detailComplete: true, stale: false, archived: false, version: 1 }],
    instruments: symbols.map(instrument),
    positions: symbols.map((symbol, index): Position => ({ id: `position-${index}`, ownerId: portfolioOwner, accountId, instrumentId: `yahoo:${symbol}`, name: symbol, assetType: 'equity', kind: 'standard', direction: 'asset', quantity: '2', valuationMode: 'market', currency: 'USD', manualUnitPrice: null, manualTotalValue: null, chainId: null, protocol: null, pool: null, observedAt: '2026-10-01T00:00:00.000Z', priceObservedAt: null, observationId: null, source: 'manual', stale: false, note: '', unlockAt: null, withdrawalRestriction: '', closed: false, version: 1 })),
    quotes: symbols.map(symbol => ({ id: `yahoo:${symbol}`, instrumentId: `yahoo:${symbol}`, currency: 'USD', price: '100', kind: 'delayed', source: 'Yahoo Finance', observedAt: '2026-10-08T20:00:00.000Z', fetchedAt: '2026-10-08T21:00:00.000Z', dataDate: null, stale: true })),
    observations: [], snapshots: [], settings: { timezone: 'UTC', observationStartedAt: null }, version: 1
  };
  const writes: { name: string; params: Record<string, unknown> }[] = [];
  const requested: string[] = [];
  let cursor = 0;
  const controls = { fxClaimed: false, browserReason: 'frequency', backfill: [] as string[] };
  const rpc: Database = async <T>(name: string, params: Record<string, unknown> = {}): Promise<T> => {
    if (name === 'get_portfolio') return structuredClone(saved) as T;
    if (name === 'acquire_refresh') return { status: 'acquired', runId: 'run', leaseToken: 'lease', cursor } as T;
    if (name === 'claim_quote_refresh') return controls.fxClaimed as T;
    if (name === 'claim_price_backfill') return controls.backfill as T;
    writes.push({ name, params });
    if (name === 'finish_refresh') cursor = params.p_cursor as number;
    if (name === 'reserve_browser_attempt') return { status: 'deferred', reason: controls.browserReason } as T;
    if (name === 'store_quotes') for (const quote of params.p_quotes as Quote[]) {
      const index = saved.quotes.findIndex(row => row.id === quote.id);
      if (index >= 0) saved.quotes[index] = quote; else saved.quotes.push(quote);
    }
    return {} as T;
  };
  const transport: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    if (url.hostname === 'api.frankfurter.dev') return Response.json([]);
    const symbol = decodeURIComponent(url.pathname.split('/').at(-1)!);
    requested.push(symbol);
    return provider ? provider(input, init) : Response.json({ chart: { result: [{ meta: { symbol, instrumentType: 'EQUITY', longName: symbol, currency: 'USD', exchangeName: 'NMS', regularMarketPrice: 150, regularMarketTime: Date.parse('2026-10-09T20:00:00.000Z') / 1000 } }], error: null } });
  };
  return { saved, writes, requested, controls,
    addWallets: () => saved.accounts.push(...[1, 2].map(index => ({ ...saved.accounts[0], id: `wallet-${index}`, kind: 'evm' as const, address: '0x' + String(index).repeat(40), source: 'debank' as const }))),
    browserAttempts: () => writes.filter(write => write.name === 'reserve_browser_attempt').map(write => write.params.p_account_id),
    run: (trigger: 'manual' | 'open' | 'cron' = 'manual', options: { accountId?: string; quotesOnly?: boolean } = {}) => runRefresh(portfolioOwner, trigger, options, rpc, { ...config, renderer: cloudflareRenderer({ accountId: 'a'.repeat(32), apiToken: 'server-only' }) }, transport) };
}

afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe('held stock refresh', () => {
  it('refreshes quotes on a reserved wallet turn and leaves that wallet queued', async () => {
    const h = harness();
    h.addWallets();
    await h.run();
    h.saved.quotes[0].fetchedAt = '2026-10-08T21:00:00.000Z';
    await h.run('manual', { quotesOnly: true });
    // A repeated price-only request with fresh quotes also leaves the wallet alone.
    await h.run('manual', { quotesOnly: true });
    expect(h.requested).toEqual(['AAPL', 'AAPL']);
    expect(h.browserAttempts()).toEqual([]);
    await h.run('cron');
    expect(h.browserAttempts()).toEqual(['wallet-1']);
  });

  it('refreshes an IPO through its shared equity ticker and snapshots net exit value', async () => {
    const h = harness();
    Object.assign(h.saved.positions[0], { assetType: 'equity', locked: true, entryPrice: '100', feePercent: '5', profitFeePercent: '20' });
    const before = structuredClone(h.saved.positions);
    expect((await h.run()).status).toBe('complete');
    expect(h.requested).toEqual(['AAPL']);
    const commit = h.writes.find(write => write.name === 'commit_portfolio')!;
    expect(commit.params.p_snapshot).toMatchObject({ valueUsd: '270' });
    expect((commit.params.p_state as StoredPortfolio).positions).toEqual(before);
  });
  it('refreshes one quote per held symbol, then snapshots updated values without confirming holdings', async () => {
    const h = harness();
    h.saved.positions.push({ ...h.saved.positions[0], id: 'duplicate-position' });
    const before = structuredClone(h.saved.positions);
    expect((await h.run()).status).toBe('complete');
    expect(h.requested).toEqual(['AAPL']);
    expect(h.saved.quotes[0]).toMatchObject({ price: '150', observedAt: '2026-10-09T20:00:00.000Z', fetchedAt: now });
    const commit = h.writes.find(write => write.name === 'commit_portfolio')!;
    expect(commit.params.p_snapshot).toMatchObject({ valueUsd: '600' });
    expect((commit.params.p_state as StoredPortfolio).positions).toEqual(before);
  });

  it('does not publish private restored metadata when refreshing its canonical stock quote', async () => {
    const h = harness();
    h.saved.instruments[0].name = 'Private investment name';
    h.saved.instruments[0].iconUrl = 'https://private.example/secret.png';
    await h.run();
    expect(h.writes.find(write => write.name === 'store_quotes')?.params.p_instruments).toEqual([instrument('AAPL')]);
    expect(h.saved.instruments[0].name).toBe('Private investment name');
  });

  it('refreshes legacy UUID listings only when live metadata confirms the holding', async () => {
    const h = harness(['AAPL', 'MSFT']);
    h.saved.instruments.forEach((row, index) => {
      row.id = h.saved.positions[index].instrumentId = crypto.randomUUID();
      row.name = 'Private name';
    });
    h.saved.instruments[1].exchange = 'LSE';
    h.saved.quotes = [];
    expect(await h.run('cron')).toMatchObject({ status: 'partial', errors: [{ symbol: 'MSFT', code: 'stock_identity_changed' }] });
    expect(h.saved.quotes).toMatchObject([{ id: h.saved.instruments[0].id, instrumentId: h.saved.instruments[0].id, price: '150' }]);
    expect(h.writes.find(write => write.name === 'store_quotes')?.params.p_instruments).toEqual([{ ...instrument('AAPL'), id: h.saved.instruments[0].id }]);
  });

  it('excludes closed, archived, manual-price and non-Yahoo holdings', async () => {
    const h = harness(['CLOSED', 'MANUAL', 'OTHER', 'ARCHIVED']);
    h.saved.positions[0].closed = true;
    h.saved.positions[1].valuationMode = 'manual_price';
    h.saved.instruments[2].provider = 'other';
    h.saved.accounts.push({ ...h.saved.accounts[0], id: 'archived-account', archived: true });
    h.saved.positions[3].accountId = 'archived-account';
    await h.run();
    expect(h.requested).toEqual([]);
    expect(h.writes.some(write => write.name === 'store_quotes' || write.name === 'commit_portfolio')).toBe(false);
  });

  it.each(['manual', 'open', 'cron'] as const)('skips freshly fetched quotes during %s refresh', async (trigger) => {
    const h = harness();
    vi.setSystemTime('2026-10-10T12:30:00.000Z');
    h.saved.quotes[0].fetchedAt = '2026-10-10T12:29:30.000Z';
    await h.run(trigger);
    expect(h.requested).toEqual([]);
  });

  it('allows manual retry after a minute while open refresh waits for the next hour', async () => {
    const h = harness();
    vi.setSystemTime('2026-10-10T12:30:00.000Z');
    h.saved.quotes[0].fetchedAt = '2026-10-10T12:28:00.000Z';
    await h.run('open');
    expect(h.requested).toEqual([]);
    await h.run('manual');
    expect(h.requested).toEqual(['AAPL']);
  });

  it.each(['open', 'cron'] as const)('refreshes quotes at the top of each hour during %s', async (trigger) => {
    const h = harness();
    // Fetched ten minutes before the hour: due again at 12:00, not an hour after the fetch.
    h.saved.quotes[0].fetchedAt = new Date(Date.parse(now) - 600_000).toISOString();
    vi.setSystemTime(Date.parse(now) - 1);
    await h.run(trigger);
    expect(h.requested).toEqual([]);
    vi.setSystemTime(now);
    await h.run(trigger);
    expect(h.requested).toEqual(['AAPL']);
  });

  it('retains prior prices and timestamps on provider failure', async () => {
    const h = harness(['AAPL'], async () => new Response('private upstream', { status: 403 }));
    const before = structuredClone(h.saved.quotes);
    const result = await h.run();
    expect(result).toMatchObject({ status: 'partial', errors: [{ source: 'equity', symbol: 'AAPL', code: 'stock_unavailable' }] });
    expect(h.saved.quotes).toEqual(before);
    expect(h.writes.some(write => write.name === 'store_quotes' || write.name === 'commit_portfolio')).toBe(false);
    expect(JSON.stringify(result)).not.toContain('private upstream');
  });

  it('keeps newer stored observations and refuses changed identity', async () => {
    const h = harness(['AAPL', 'MSFT']);
    h.saved.quotes[0].observedAt = '2026-10-10T11:00:00.000Z';
    h.saved.instruments[1].currency = 'EUR';
    const before = structuredClone(h.saved.quotes);
    const result = await h.run();
    expect(result).toMatchObject({ status: 'partial', errors: [{ source: 'equity', symbol: 'MSFT', code: 'stock_identity_changed' }] });
    expect(h.saved.quotes).toEqual(before);
    expect(h.writes.some(write => write.name === 'store_quotes')).toBe(false);
  });

  it('requests every held symbol in one run with at most four concurrent calls', async () => {
    let active = 0;
    let maxActive = 0;
    const h = harness(Array.from({ length: 16 }, (_, i) => `STOCK${i}`), async () => {
      maxActive = Math.max(maxActive, ++active);
      await new Promise(resolve => setTimeout(resolve, 1));
      active--;
      return new Response('', { status: 503 });
    });
    await h.run();
    expect(h.requested).toHaveLength(16);
    expect(maxActive).toBeLessThanOrEqual(4);
  });

  it('aborts slow provider calls at the overall budget and starts no later batch', async () => {
    const timeout = AbortSignal.timeout.bind(AbortSignal);
    vi.spyOn(AbortSignal, 'timeout').mockImplementation(ms => timeout(ms === 20_000 ? 20 : ms));
    let aborted = 0;
    const h = harness(Array.from({ length: 12 }, (_, i) => `STOCK${i}`), async (_input, init) => new Promise((_resolve, reject) => {
      init!.signal!.addEventListener('abort', () => { aborted++; reject(init!.signal!.reason); }, { once: true });
    }));
    const result = await h.run();
    expect(h.requested).toHaveLength(4);
    expect(aborted).toBe(4);
    expect(result.status).toBe('partial');
    expect(h.writes.some(write => write.name === 'store_quotes')).toBe(false);
  });

  it('refreshes all sixteen symbols in one scheduled run and none again within the hour', async () => {
    const h = harness(Array.from({ length: 16 }, (_, i) => `STOCK${i}`));
    await h.run('open');
    expect(new Set(h.requested).size).toBe(16);
    await h.run('open');
    expect(h.requested).toHaveLength(16);
  });

  it('does not start a browser attempt during stock quote work', async () => {
    const h = harness();
    h.saved.accounts.push({ ...h.saved.accounts[0], id: 'wallet', kind: 'evm', address: '0x' + '1'.repeat(40), source: 'debank' });
    await h.run('cron');
    expect(h.writes.some(write => write.name === 'reserve_browser_attempt')).toBe(false);
  });

  it('alternates failed stocks with deferred wallets and keeps rotating across multiple wallets', async () => {
    const h = harness(['AAPL'], async () => new Response('', { status: 503 }));
    h.addWallets();
    for (let index = 0; index < 6; index++) await h.run('cron');
    expect(h.requested).toEqual(['AAPL', 'AAPL', 'AAPL']);
    expect(h.browserAttempts()).toEqual(['wallet-1', 'wallet-2', 'wallet-1']);
  });

  it('keeps a pending browser turn through an open refresh and an FX-only pass', async () => {
    const h = harness(['AAPL'], async () => new Response('', { status: 503 }));
    h.addWallets();
    await h.run('cron');
    await h.run('open');
    expect(h.browserAttempts()).toEqual([]);
    h.controls.fxClaimed = true;
    await h.run('cron');
    expect(h.browserAttempts()).toEqual([]);
    h.controls.fxClaimed = false;
    await h.run('cron');
    expect(h.browserAttempts()).toEqual(['wallet-1']);
  });

  it('allows an explicit wallet refresh and resumes the normal stock and wallet rotation', async () => {
    const h = harness(['AAPL'], async () => new Response('', { status: 503 }));
    h.addWallets();
    await h.run('manual', { accountId: 'wallet-2' });
    expect(h.browserAttempts()).toEqual(['wallet-2']);
    expect(h.requested).toEqual([]);
    await h.run('cron');
    await h.run('cron');
    expect(h.requested).toEqual(['AAPL']);
    expect(h.browserAttempts()).toEqual(['wallet-2', 'wallet-1']);
  });

  it('skips a wallet kept by hand in the rotation and explains a direct balance check', async () => {
    const h = harness([]);
    h.addWallets();
    h.saved.accounts[1].source = 'manual';
    expect(await h.run('manual', { accountId: 'wallet-1' })).toMatchObject({ errors: [expect.objectContaining({ accountId: 'wallet-1', code: 'manual_confirmation_required' })] });
    expect(h.browserAttempts()).toEqual([]);
    await h.run('cron');
    expect(h.browserAttempts()).toEqual(['wallet-2']);
  });

  it('preserves the pending wallet turn when an unrelated manual account cannot be refreshed', async () => {
    const h = harness(['AAPL'], async () => new Response('', { status: 503 }));
    h.addWallets();
    await h.run('cron');
    await h.run('manual', { accountId });
    await h.run('cron');
    expect(h.requested).toEqual(['AAPL']);
    expect(h.browserAttempts()).toEqual(['wallet-1']);
  });

  it('keeps quote turns available while browser quota is deferred', async () => {
    const h = harness(['AAPL'], async () => new Response('', { status: 503 }));
    h.addWallets();
    h.controls.browserReason = 'quota_deferred';
    for (let index = 0; index < 4; index++) await h.run('cron');
    expect(h.requested).toEqual(['AAPL', 'AAPL']);
    expect(h.browserAttempts()).toEqual(['wallet-1', 'wallet-1']);
  });

  it('continues with the remaining active wallet when the account list changes', async () => {
    const h = harness(['AAPL'], async () => new Response('', { status: 503 }));
    h.addWallets();
    await h.run('cron');
    await h.run('cron');
    h.saved.accounts.find(account => account.id === 'wallet-1')!.archived = true;
    await h.run('cron');
    await h.run('cron');
    expect(h.browserAttempts()).toEqual(['wallet-1', 'wallet-2']);
  });

  it('keeps alternation independent between owners', async () => {
    const fail: typeof fetch = async () => new Response('', { status: 503 });
    const first = harness(['AAPL'], fail);
    const second = harness(['MSFT'], fail, '33333333-3333-4333-8333-333333333333');
    first.addWallets();
    second.addWallets();
    await first.run('cron');
    await second.run('cron');
    expect(first.requested).toEqual(['AAPL']);
    expect(second.requested).toEqual(['MSFT']);
    await first.run('cron');
    expect(first.browserAttempts()).toEqual(['wallet-1']);
    expect(second.browserAttempts()).toEqual([]);
    await second.run('cron');
    expect(second.browserAttempts()).toEqual(['wallet-1']);
  });
});

describe('hourly stock history', () => {
  it('loads a month of hourly prices once for a held ticker, converting minor currency units', async () => {
    const hour = Date.parse('2026-10-09T14:30:00.000Z') / 1000;
    const urls: string[] = [];
    const meta = { symbol: 'VOD.L', instrumentType: 'EQUITY', longName: 'Vodafone', currency: 'GBp', exchangeName: 'LSE', regularMarketPrice: 7000, regularMarketTime: Date.parse('2026-10-09T20:00:00.000Z') / 1000 };
    const h = harness(['VOD.L'], async (input) => {
      urls.push(String(input));
      return String(input).includes('interval=1h')
        ? Response.json({ chart: { result: [{ meta, timestamp: [hour, hour + 3600, hour + 7200], indicators: { quote: [{ close: [7000, null, 7100] }] } }], error: null } })
        : Response.json({ chart: { result: [{ meta }], error: null } });
    });
    Object.assign(h.saved.instruments[0], { currency: 'GBP', exchange: 'LSE' });
    h.controls.backfill = ['yahoo:VOD.L'];
    expect(await h.run('cron')).toMatchObject({ status: 'complete', errors: [] });
    expect(urls.some(url => url.endsWith('/v8/finance/chart/VOD.L?interval=1h&range=1mo'))).toBe(true);
    expect(h.writes.find(write => write.name === 'store_price_history')?.params).toEqual({
      p_points: [{ instrumentId: 'yahoo:VOD.L', at: '2026-10-09T14:30:00.000Z', price: '70' }, { instrumentId: 'yahoo:VOD.L', at: '2026-10-09T16:30:00.000Z', price: '71' }],
      p_completed: ['yahoo:VOD.L']
    });
  });

  it('does not backfill a restored listing with prices from a different exchange', async () => {
    const meta = { symbol: 'AAPL', instrumentType: 'EQUITY', exchangeName: 'NMS', currency: 'USD', regularMarketPrice: 150, regularMarketTime: Date.parse(now) / 1000 };
    const h = harness(['AAPL'], async input => Response.json({ chart: { result: [String(input).includes('interval=1h')
      ? { meta: { ...meta, exchangeName: 'LSE' }, timestamp: [meta.regularMarketTime], indicators: { quote: [{ close: [150] }] } } : { meta }] } }));
    const id = h.saved.positions[0].instrumentId = h.saved.instruments[0].id = crypto.randomUUID();
    h.controls.backfill = [id];
    expect(await h.run('cron')).toMatchObject({ status: 'partial', errors: [{ symbol: 'AAPL', code: 'stock_identity_changed' }] });
    expect(h.writes.some(write => write.name === 'store_price_history')).toBe(false);
  });

  it('loads every held ticker’s history in one run, stored in parts below the database limit', async () => {
    const symbols = Array.from({ length: 12 }, (_, i) => `STOCK${i}`);
    const start = Date.parse(now) / 1000 - 400 * 3600;
    const h = harness(symbols, async (input) => {
      const symbol = decodeURIComponent(new URL(String(input)).pathname.split('/').at(-1)!);
      const meta = { symbol, instrumentType: 'EQUITY', longName: symbol, currency: 'USD', exchangeName: 'NMS', regularMarketPrice: 150, regularMarketTime: Date.parse('2026-10-09T20:00:00.000Z') / 1000 };
      return String(input).includes('interval=1h')
        ? Response.json({ chart: { result: [{ meta, timestamp: Array.from({ length: 400 }, (_, i) => start + i * 3600), indicators: { quote: [{ close: Array.from({ length: 400 }, () => 150) }] } }], error: null } })
        : Response.json({ chart: { result: [{ meta }], error: null } });
    });
    h.controls.backfill = symbols.map(symbol => `yahoo:${symbol}`);
    expect(await h.run('cron')).toMatchObject({ status: 'complete', errors: [] });
    const stored = h.writes.filter(write => write.name === 'store_price_history').map(write => write.params);
    expect(stored.length).toBeGreaterThan(1);
    expect(stored.every(call => (call.p_points as unknown[]).length <= 4_000)).toBe(true);
    expect(stored.flatMap(call => call.p_completed as string[]).sort()).toEqual([...h.controls.backfill].sort());
  });

  it('keeps a ticker unmarked when its history is unavailable, without failing the quote refresh', async () => {
    const h = harness(['AAPL'], async (input) => String(input).includes('interval=1h')
      ? new Response('busy', { status: 503 })
      : Response.json({ chart: { result: [{ meta: { symbol: 'AAPL', instrumentType: 'EQUITY', longName: 'Apple', currency: 'USD', exchangeName: 'NMS', regularMarketPrice: 150, regularMarketTime: Date.parse('2026-10-09T20:00:00.000Z') / 1000 } }], error: null } }));
    h.controls.backfill = ['yahoo:AAPL'];
    expect(await h.run('cron')).toMatchObject({ status: 'partial', errors: [{ source: 'equity', symbol: 'AAPL', code: 'stock_unavailable' }] });
    expect(h.writes.some(write => write.name === 'store_quotes')).toBe(true);
    expect(h.writes.some(write => write.name === 'store_price_history')).toBe(false);
  });
});
