import { chains } from '../catalog.ts';
import { Decimal } from '../domain/decimal.ts';
import type { Instrument, Quote } from '../domain/types.ts';
import { readBoundedText } from './http.ts';
import { retryAfter, SourceError } from './sources.ts';

/** Crypto market prices come from the free DefiLlama coins API: no key, priced by chain and contract address. */
export const CRYPTO_PRICE_SOURCE = 'DefiLlama';
const base = 'https://coins.llama.fi';
/** DefiLlama marks thinly traded tokens with a lower confidence; such prices are treated as missing. */
export const MINIMUM_CONFIDENCE = 0.9;
/**
 * History for the change column: 30 days of four-hour points and the last 7 days hourly. One chart request returns at
 * most 500 points across its coins, so each request asks for two coins. Hourly points of thinly traded tokens need a
 * wider search window than DefiLlama's default.
 */
const HISTORY_SERIES = [{ query: 'span=180&period=4h' }, { query: 'span=168&period=1h&searchWidth=600' }] as const;
const HISTORY_COINS_PER_REQUEST = 2;
const PRICE_COINS_PER_REQUEST = 40;

export interface CryptoToken { chainId: string | null; contractAddress: string | null; native: boolean; symbol: string | null; iconUrl?: string | null }
export interface PricePoint { at: string; price: string }

/** The shared market instrument of a token on a supported EVM chain, or null when the token cannot be identified. */
export function cryptoInstrument(token: CryptoToken): Instrument | null {
  const chain = chains.find(entry => entry.id === token.chainId);
  const contract = token.contractAddress?.toLowerCase() ?? null;
  if (!chain || (token.native ? contract !== null : !contract || !/^0x[\da-f]{40}$/.test(contract))) return null;
  const symbol = token.symbol?.trim().slice(0, 80) || (token.native ? 'Native coin' : 'Token');
  return {
    id: `defillama:${chain.id}:${token.native ? 'native' : contract}`, assetType: 'crypto', name: symbol, symbol, currency: 'USD', quoteUnitFactor: '1',
    provider: 'defillama', providerId: token.native ? `coingecko:${chain.nativeCoin}` : `${chain.llamaChain}:${contract}`,
    exchange: null, isin: null, chainId: chain.id, contractAddress: token.native ? null : contract, native: token.native,
    iconUrl: token.iconUrl ?? null
  };
}

async function requestLlama(path: string, fetchImpl: typeof fetch, now: Date): Promise<Record<string, unknown>> {
  let response: Response;
  try {
    response = await fetchImpl(`${base}${path}`, { redirect: 'error', signal: AbortSignal.timeout(15_000), headers: { accept: 'application/json' } });
  } catch { throw new SourceError('crypto_unavailable'); }
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined);
    throw new SourceError(response.status === 429 ? 'crypto_rate_limited' : 'crypto_unavailable', retryAfter(response, now));
  }
  let body: string;
  try { body = await readBoundedText(response, 2_000_000); }
  catch (error) { throw new SourceError(error instanceof Error && error.message === 'body_too_large' ? 'crypto_invalid_response' : 'crypto_unavailable'); }
  let data: unknown;
  try { data = JSON.parse(body); } catch { throw new SourceError('crypto_invalid_response'); }
  const coins = data && typeof data === 'object' && !Array.isArray(data) ? (data as { coins?: unknown }).coins : undefined;
  if (!coins || typeof coins !== 'object' || Array.isArray(coins)) throw new SourceError('crypto_invalid_response');
  return coins as Record<string, unknown>;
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
