import { chains } from '../catalog.ts';
import { Decimal } from '../domain/decimal.ts';
import { newInstrument } from '../domain/records.ts';
import type { Instrument, Quote } from '../domain/types.ts';
import { fetchJson, jsonObject, SourceError } from './http.ts';

/** Crypto market prices come from the free DefiLlama coins API: no key, priced by chain and contract address. */
const CRYPTO_PRICE_SOURCE = 'DefiLlama';
const base = 'https://coins.llama.fi';
/** DefiLlama marks thinly traded tokens with a lower confidence; such prices are treated as missing. */
const MINIMUM_CONFIDENCE = 0.9;
/**
 * History for the change column: 30 days of four-hour points and the last 7 days hourly. One chart request returns at
 * most 500 points across its coins, so each request asks for two coins. Hourly points of thinly traded tokens need a
 * wider search window than DefiLlama's default.
 */
const HISTORY_SERIES = [{ query: 'span=180&period=4h' }, { query: 'span=168&period=1h&searchWidth=600' }] as const;
const HISTORY_COINS_PER_REQUEST = 2;
const PRICE_COINS_PER_REQUEST = 40;

interface CryptoToken { chainId: string | null; contractAddress: string | null; native: boolean; symbol: string | null; iconUrl?: string | null }
export interface PricePoint { at: string; price: string }

/** The shared market instrument of a token on a supported EVM chain, or null when the token cannot be identified. */
export function cryptoInstrument(token: CryptoToken): Instrument | null {
  const chain = chains.find(entry => entry.id === token.chainId);
  const contract = token.contractAddress?.toLowerCase() ?? null;
  if (!chain || (token.native ? contract !== null : !contract || !/^0x[\da-f]{40}$/.test(contract))) return null;
  const symbol = token.symbol?.trim().slice(0, 80) || (token.native ? 'Native coin' : 'Token');
  return newInstrument({
    id: `defillama:${chain.id}:${token.native ? 'native' : contract}`, assetType: 'crypto', name: symbol, symbol,
    provider: 'defillama', providerId: token.native ? `coingecko:${chain.nativeCoin}` : `${chain.llamaChain}:${contract}`,
    chainId: chain.id, contractAddress: token.native ? null : contract, native: token.native, iconUrl: token.iconUrl ?? null
  });
}

async function requestLlama(path: string, fetchImpl: typeof fetch, now: Date): Promise<Record<string, unknown>> {
  const data = await fetchJson(fetchImpl, `${base}${path}`, { source: 'crypto', maxBytes: 2_000_000, now, init: { headers: { accept: 'application/json' } } });
  return jsonObject(jsonObject(data, 'crypto').coins, 'crypto');
}

function decimalPrice(value: unknown): string | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return null;
  const price = new Decimal(value);
  return price.isFinite() && price.gt(0) ? price.toFixed() : null;
}

function confident(row: Record<string, unknown>) {
  return row.confidence === undefined || (typeof row.confidence === 'number' && row.confidence >= MINIMUM_CONFIDENCE);
}

function chunks<T>(rows: T[], size: number): T[][] {
  return Array.from({ length: Math.ceil(rows.length / size) }, (_, index) => rows.slice(index * size, (index + 1) * size));
}

/** DefiLlama coin keys: `chain:0x…` for a contract, `coingecko:id` for a native coin. Anything else is never requested. */
const coinKey = /^[a-z][a-z\d-]{0,40}:(?:0x[\da-f]{40}|[a-z\d][a-z\d-]{0,80})$/;

function coinsPath(instruments: Instrument[]) {
  return [...new Set(instruments.map(instrument => instrument.providerId!))].join(',');
}

/**
 * Current USD prices for DefiLlama instruments, one quote per instrument. Tokens DefiLlama does not price, or prices
 * with low confidence, are left out; the caller keeps the wallet source's value for them.
 */
export async function fetchCryptoPrices(instruments: Instrument[], fetchImpl: typeof fetch = fetch, now = new Date()): Promise<Map<string, { quote: Quote; symbol: string | null }>> {
  const priced = instruments.filter(instrument => instrument.provider === 'defillama' && coinKey.test(instrument.providerId ?? ''));
  const result = new Map<string, { quote: Quote; symbol: string | null }>();
  for (const batch of chunks(priced, PRICE_COINS_PER_REQUEST)) {
    const coins = await requestLlama(`/prices/current/${coinsPath(batch)}?searchWidth=4h`, fetchImpl, now);
    for (const instrument of batch) {
      const row = coins[instrument.providerId!];
      if (!row || typeof row !== 'object') continue;
      const entry = row as Record<string, unknown>;
      const price = decimalPrice(entry.price);
      const timestamp = entry.timestamp;
      if (!price || !confident(entry) || typeof timestamp !== 'number' || !Number.isSafeInteger(timestamp) || timestamp <= 0 || timestamp * 1000 > now.getTime() + 300_000) continue;
      const observedAt = new Date(Math.min(timestamp * 1000, now.getTime())).toISOString();
      result.set(instrument.id, {
        symbol: typeof entry.symbol === 'string' && /^[\p{L}\p{N}$._+-]{1,40}$/u.test(entry.symbol) ? entry.symbol : null,
        quote: { id: instrument.id, instrumentId: instrument.id, currency: 'USD', price, kind: 'delayed', source: CRYPTO_PRICE_SOURCE,
          observedAt, fetchedAt: now.toISOString(), dataDate: null, stale: now.getTime() - timestamp * 1000 > 86_400_000 }
      });
    }
  }
  return result;
}

/** USD price history per instrument, oldest first: 30 days every four hours and the last 7 days every hour. */
export async function fetchCryptoHistory(instruments: Instrument[], fetchImpl: typeof fetch = fetch, now = new Date()): Promise<Map<string, PricePoint[]>> {
  const found = new Map<string, Map<string, string>>();
  const priced = instruments.filter(instrument => instrument.provider === 'defillama' && coinKey.test(instrument.providerId ?? ''));
  for (const instrument of priced) found.set(instrument.id, new Map());
  for (const series of HISTORY_SERIES) for (const batch of chunks(priced, HISTORY_COINS_PER_REQUEST)) {
    const coins = await requestLlama(`/chart/${coinsPath(batch)}?${series.query}`, fetchImpl, now);
    for (const instrument of batch) {
      const row = coins[instrument.providerId!] as Record<string, unknown> | undefined;
      if (!row || typeof row !== 'object' || !Array.isArray(row.prices) || !confident(row)) continue;
      for (const point of row.prices) {
        if (!point || typeof point !== 'object') continue;
        const { timestamp, price } = point as Record<string, unknown>;
        const amount = decimalPrice(price);
        if (amount && typeof timestamp === 'number' && Number.isSafeInteger(timestamp) && timestamp > 0 && timestamp * 1000 <= now.getTime())
          found.get(instrument.id)!.set(new Date(timestamp * 1000).toISOString(), amount);
      }
    }
  }
  return new Map([...found].map(([id, points]) => [id, [...points].sort(([left], [right]) => left.localeCompare(right)).map(([at, price]) => ({ at, price }))]));
}

/**
 * Whether a market valuation agrees with the wallet source's own value of the same holding. Small holdings are not
 * compared, because the source rounds them to whole dollars; above that a 20% gap points to a wrong token match.
 */
export function pricesAgree(sourceValueUsd: string, marketValueUsd: string): boolean {
  const source = new Decimal(sourceValueUsd).abs();
  if (source.lt(25)) return true;
  return new Decimal(marketValueUsd).abs().minus(source).abs().div(source).lte('0.2');
}

/** USD exchange rates of the given currencies from Frankfurter, as quotes of USD per unit. USD itself needs no request. */
export async function fetchFx(currencies: string[], fetchImpl: typeof fetch = fetch, now = new Date()): Promise<Quote[]> {
  const requested = new Set(currencies.map((code) => code.trim().toUpperCase()).filter((code) => /^[A-Z]{3}$/.test(code)));
  const fetchedAt = now.toISOString();
  const quotes: Quote[] = [];
  if (requested.delete('USD')) {
    quotes.push({ id: 'fx:USD', instrumentId: null, currency: 'USD', price: '1', kind: 'fx', source: 'USD identity', observedAt: fetchedAt, fetchedAt, dataDate: fetchedAt.slice(0, 10), stale: false });
  }
  if (!requested.size) return quotes;
  // Fetch the supported set once: an unsupported requested currency cannot reject the whole batch.
  const rows = await fetchJson(fetchImpl, 'https://api.frankfurter.dev/v2/rates?base=USD&expand=providers', {
    source: 'fx', maxBytes: 256_000, retries: 2, now, init: { headers: { accept: 'application/json' } }
  });
  if (!Array.isArray(rows)) throw new SourceError('fx_invalid_response');
  const seen = new Set<string>();
  for (const row of rows) {
    if (!row || typeof row !== 'object' || row.base !== 'USD' || !requested.has(row.quote) || seen.has(row.quote)) continue;
    const date = typeof row.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(row.date) ? new Date(`${row.date}T00:00:00.000Z`) : null;
    if (!date || !Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== row.date || date > now) continue;
    if (!['string', 'number'].includes(typeof row.rate) || !/^\d+(?:\.\d+)?$/.test(String(row.rate))) continue;
    const rate = new Decimal(row.rate);
    if (!rate.isFinite() || !rate.gt(0)) continue;
    seen.add(row.quote);
    const providers = Array.isArray(row.providers) ? row.providers.flatMap((provider: unknown) =>
      provider && typeof provider === 'object' && 'key' in provider && typeof provider.key === 'string'
        && /^[a-z\d_-]{1,32}$/i.test(provider.key) && !('excluded' in provider && provider.excluded === true) ? [provider.key] : []).join(', ') : '';
    quotes.push({ id: `fx:${row.quote}`, instrumentId: null, currency: row.quote, price: new Decimal(1).div(rate).toFixed(), kind: 'fx', source: `Frankfurter v2${providers ? ` (${providers})` : ' (reference)'}`, observedAt: date.toISOString(), fetchedAt, dataDate: row.date, stale: false });
  }
  return quotes;
}

/** Price historical wallet observations at a nearby market quote, never at today's price. */
export async function fetchDatedCryptoPrices(instrument: Instrument, instants: string[], fetchImpl: typeof fetch): Promise<Map<string, string>> {
  const key = instrument.providerId ?? '';
  const prices = new Map<string, string>();
  if (instrument.provider !== 'defillama' || !coinKey.test(key)) return prices;
  for (const dates of chunks(instants, 60)) {
    const timestamps = dates.map(at => Math.floor(Date.parse(at) / 1000));
    const query = new URLSearchParams({ coins: JSON.stringify({ [key]: timestamps }), searchWidth: '4h' });
    const coins = await requestLlama(`/batchHistorical?${query}`, fetchImpl, new Date());
    const row = coins[key] as { prices?: unknown } | undefined;
    if (!Array.isArray(row?.prices)) continue;
    for (const [i, timestamp] of timestamps.entries()) {
      let nearest = Infinity;
      for (const observation of row.prices) {
        if (!observation || typeof observation !== 'object' || !Number.isSafeInteger(observation.timestamp) || !confident(observation)) continue;
        const distance = Math.abs(timestamp - observation.timestamp);
        const price = decimalPrice(observation.price);
        if (price && distance <= 4 * 3600 && distance < nearest) {
          prices.set(dates[i], price);
          nearest = distance;
        }
      }
    }
  }
  return prices;
}
