import { currencies } from '../catalog.ts';
import { Decimal } from '../domain/decimal.ts';
import type { Instrument, PortfolioData, Quote } from '../domain/types.ts';
import { instrumentIdentity, yahooSymbolPattern } from '../domain/validation.ts';
import { readBoundedText } from './http.ts';
import { retryAfter, SourceError } from './sources.ts';

export interface StockSearchResult {
  symbol: string;
  name: string;
  exchange: string | null;
  assetType: 'equity' | 'fund';
}

function stockType(type: unknown): StockSearchResult['assetType'] | null {
  return type === 'EQUITY' ? 'equity' : type === 'ETF' || type === 'MUTUALFUND' ? 'fund' : null;
}

async function requestYahoo(path: string, fetchImpl: typeof fetch, now: Date): Promise<Record<string, unknown>> {
  let response: Response;
  try {
    response = await fetchImpl(`https://query1.finance.yahoo.com${path}`, {
      redirect: 'error', signal: AbortSignal.timeout(15_000), headers: { accept: 'application/json', 'user-agent': 'PortfolioTracker/1.0' }
    });
  } catch { throw new SourceError('stock_unavailable'); }
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined);
    throw new SourceError(response.status === 429 ? 'stock_rate_limited' : response.status === 404 ? 'stock_not_found' : 'stock_unavailable', retryAfter(response, now));
  }
  let body: string;
  try { body = await readBoundedText(response, 1_000_000); }
  catch (error) {
    await response.body?.cancel().catch(() => undefined);
    throw new SourceError(error instanceof Error && error.message === 'body_too_large' ? 'stock_invalid_response' : 'stock_unavailable');
  }
  try {
    const data: unknown = JSON.parse(body);
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error();
    return data as Record<string, unknown>;
  } catch { throw new SourceError('stock_invalid_response'); }
}

export async function searchStocks(query: string, fetchImpl: typeof fetch = fetch): Promise<StockSearchResult[]> {
  query = query.trim();
  if (query.length > 100) throw new SourceError('stock_invalid_query');
  if (!query) return [];
  const data = await requestYahoo(`/v1/finance/search?q=${encodeURIComponent(query)}&quotesCount=12&newsCount=0`, fetchImpl, new Date());
  if (!Array.isArray(data.quotes)) throw new SourceError('stock_invalid_response');
  const results: StockSearchResult[] = [];
  const seen = new Set<string>();
  for (const row of data.quotes) {
    if (!row || typeof row !== 'object') continue;
    const assetType = stockType(row.quoteType);
    if (!assetType || typeof row.symbol !== 'string' || !yahooSymbolPattern.test(row.symbol) || seen.has(row.symbol)) continue;
    const name = [row.longname, row.shortname].find(value => typeof value === 'string' && value.trim());
    const exchange = [row.exchDisp, row.exchange].find(value => typeof value === 'string' && value.trim());
    seen.add(row.symbol);
    results.push({ symbol: row.symbol, name: name?.trim().slice(0, 200) ?? row.symbol, exchange: exchange?.trim().slice(0, 100) ?? null, assetType });
    if (results.length === 12) break;
  }
  return results;
}

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

/**
 * Whether a last trade price is behind its market. A closed market keeps its last close, so a price falls behind only
 * once it is over a day old and the market has been open for an hour since it. Yahoo reports the current regular
 * session, or the next one while the market is closed. Without a session, a price over four days old (longer than a
 * long weekend) is behind.
 */
function behindMarket(meta: Record<string, unknown>, tradedAt: number, now: Date) {
  const age = now.getTime() - tradedAt;
  const session = (meta.currentTradingPeriod as { regular?: { start?: unknown } } | null | undefined)?.regular;
  const start = typeof session?.start === 'number' && Number.isSafeInteger(session.start) && session.start > 0 ? session.start * 1000 : null;
  if (start === null) return age > 4 * DAY;
  return age > DAY && start > tradedAt && now.getTime() - start >= HOUR;
}

export async function fetchStock(symbol: string, fetchImpl: typeof fetch = fetch, now = new Date()): Promise<{ instrument: Instrument; quote: Quote }> {
  symbol = symbol.trim().toUpperCase();
  if (!yahooSymbolPattern.test(symbol)) throw new SourceError('stock_invalid_symbol');
  const data = await requestYahoo(`/v8/finance/chart/${encodeURIComponent(symbol)}?interval=1d&range=5d`, fetchImpl, now);
  const chart = data.chart as { error?: unknown; result?: { meta?: Record<string, unknown> }[] } | undefined;
  const meta = chart && !chart.error && Array.isArray(chart.result) && chart.result.length === 1 ? chart.result[0]?.meta : undefined;
  const assetType = stockType(meta?.instrumentType);
  if (!meta || meta.symbol !== symbol || !assetType || typeof meta.currency !== 'string'
    || typeof meta.exchangeName !== 'string' || !meta.exchangeName.trim()) throw new SourceError('stock_invalid_response');
  const minorCurrency = ({ GBp: 'GBP', ZAc: 'ZAR', ILA: 'ILS' } as Record<string, string>)[meta.currency];
  const currency = minorCurrency ?? meta.currency;
  if (!currencies.some(entry => entry.code === currency)) throw new SourceError('stock_unsupported_currency');
  const price = meta.regularMarketPrice;
  const timestamp = meta.regularMarketTime;
  if (!['number', 'string'].includes(typeof price) || String(price).length > 100 || !/^\d+(?:\.\d+)?$/.test(String(price))
    || typeof timestamp !== 'number' || !Number.isSafeInteger(timestamp) || timestamp <= 0 || timestamp * 1000 > now.getTime()) throw new SourceError('stock_invalid_response');
  const amount = new Decimal(String(price)).times(minorCurrency ? '0.01' : '1');
  if (!amount.isFinite() || !amount.gt(0)) throw new SourceError('stock_invalid_response');
  const observedAt = new Date(timestamp * 1000).toISOString();
  const instrument: Instrument = {
    id: `yahoo:${symbol}`, assetType, symbol, name: [meta.longName, meta.shortName].find((value): value is string => typeof value === 'string' && !!value.trim())?.trim().slice(0, 200) ?? symbol,
    currency, quoteUnitFactor: '1', provider: 'yahoo', providerId: symbol,
    exchange: meta.exchangeName.trim().slice(0, 100),
    isin: null, chainId: null, contractAddress: null, native: false, iconUrl: null
  };
  return {
    instrument,
    quote: { id: instrument.id, instrumentId: instrument.id, currency, price: amount.toFixed(), kind: 'delayed', source: 'Yahoo Finance',
      observedAt, fetchedAt: now.toISOString(), dataDate: null, stale: behindMarket(meta, timestamp * 1000, now) }
  };
}

/**
 * About a month of hourly prices for a held ticker, oldest first, in the instrument's quote currency: Yahoo returns
 * roughly seven bars per trading day. Only prices for the same listing are accepted.
 */
export async function fetchStockHistory(instrument: Instrument, fetchImpl: typeof fetch = fetch, now = new Date()): Promise<{ at: string; price: string }[]> {
  const symbol = instrument.providerId?.trim().toUpperCase() ?? '';
  if (!yahooSymbolPattern.test(symbol)) throw new SourceError('stock_invalid_symbol');
  const data = await requestYahoo(`/v8/finance/chart/${encodeURIComponent(symbol)}?interval=1h&range=1mo`, fetchImpl, now);
  const chart = data.chart as { error?: unknown; result?: { meta?: Record<string, unknown>; timestamp?: unknown; indicators?: { quote?: { close?: unknown }[] } }[] } | undefined;
  const result = chart && !chart.error && Array.isArray(chart.result) && chart.result.length === 1 ? chart.result[0] : undefined;
  const meta = result?.meta;
  const minorCurrency = typeof meta?.currency === 'string' ? ({ GBp: 'GBP', ZAc: 'ZAR', ILA: 'ILS' } as Record<string, string>)[meta.currency] : undefined;
  const closes = result?.indicators?.quote?.[0]?.close;
  if (!meta || meta.symbol !== symbol || (minorCurrency ?? meta.currency) !== instrument.currency || !Array.isArray(result.timestamp) || !Array.isArray(closes) || closes.length !== result.timestamp.length) throw new SourceError('stock_invalid_response');
  if (stockType(meta.instrumentType) !== instrument.assetType || typeof meta.exchangeName !== 'string'
    || meta.exchangeName.trim().toUpperCase() !== instrument.exchange?.toUpperCase() || !new Decimal(instrument.quoteUnitFactor).eq(1)) throw new SourceError('stock_identity_changed');
  const points = new Map<string, string>();
  result.timestamp.forEach((timestamp: unknown, index: number) => {
    const close = closes[index];
    if (typeof timestamp !== 'number' || !Number.isSafeInteger(timestamp) || timestamp <= 0 || timestamp * 1000 > now.getTime() || typeof close !== 'number' || !Number.isFinite(close) || close <= 0) return;
    points.set(new Date(timestamp * 1000).toISOString(), new Decimal(close).times(minorCurrency ? '0.01' : '1').toFixed());
  });
  return [...points].sort(([left], [right]) => left.localeCompare(right)).map(([at, price]) => ({ at, price }));
}

export function stockQuoteForPortfolio(fetched: Awaited<ReturnType<typeof fetchStock>>, current: Pick<PortfolioData, 'instruments' | 'quotes'>) {
  const instrument = current.instruments.find(row => row.id === fetched.instrument.id);
  if (instrument && instrumentIdentity(instrument) !== instrumentIdentity(fetched.instrument)) throw new SourceError('stock_identity_changed');
  const quote = current.quotes.reduce((latest, row) => row.instrumentId === fetched.instrument.id && row.currency === fetched.quote.currency
    && Date.parse(row.observedAt) > Date.parse(latest.observedAt) ? row : latest, fetched.quote);
  return { instrument: fetched.instrument, quote };
}
