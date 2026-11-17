import { bitcoinAccountKey, bitcoinAddress, BITCOIN_FORMATS, type BitcoinFormat, type BitcoinScanMode } from '../domain/bitcoin.ts';
import type { Account, Instrument, Observation, Position, Quote } from '../domain/types.ts';
import type { RefreshProblem } from '../shared/refresh-errors.ts';
import type { Rpc, StoredPortfolio } from './api.ts';
import { fetchCryptoPrices } from './prices.ts';
import type { FetchedPrices } from './wallets.ts';
import { readBoundedText } from './http.ts';
import { retryAfter, SourceError } from './sources.ts';

export const BITCOIN_GAP_LIMIT = 20;
const ADDRESS_LIMIT = 200; // Per format and branch. A scan that reaches this cap without a full gap fails.
const BATCH_SIZE = 8;
const MAX_SATOSHIS = 2_100_000_000_000_000n;

export const bitcoinInstrument: Instrument = {
  id: 'defillama:bitcoin:native', assetType: 'crypto', name: 'Bitcoin', symbol: 'BTC', currency: 'USD', quoteUnitFactor: '1',
  provider: 'defillama', providerId: 'coingecko:bitcoin', exchange: null, isin: null,
  chainId: null, contractAddress: null, native: false, iconUrl: null
};

async function addressStats(base: string, address: string, fetchImpl: typeof fetch, signal: AbortSignal) {
  let response: Response;
  try {
    response = await fetchImpl(`${base}/address/${address}`, { redirect: 'error', signal, headers: { accept: 'application/json' } });
  } catch { throw new SourceError('bitcoin_unavailable'); }
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined);
    throw new SourceError(response.status === 429 ? 'bitcoin_rate_limited' : 'bitcoin_unavailable', retryAfter(response, new Date()));
  }
  try {
    const body = JSON.parse(await readBoundedText(response, 8_192));
    const { tx_count: transactions, funded_txo_sum: funded, spent_txo_sum: spent } = body.chain_stats;
    if (body.address !== address || ![transactions, funded, spent].every(value => Number.isSafeInteger(value) && value >= 0)
      || spent > funded || (transactions === 0 && funded !== 0)) throw new Error();
    return { used: transactions > 0, balance: BigInt(funded) - BigInt(spent) };
  } catch { throw new SourceError('bitcoin_invalid_response'); }
}

export async function scanBitcoinAccount(xpub: string, mode: BitcoinScanMode, fetchImpl: typeof fetch, timeoutMs: number, apiUrl = 'https://blockstream.info/api') {
  const { key, format } = bitcoinAccountKey(xpub);
  const formats = format ? [format] : mode === 'auto' ? BITCOIN_FORMATS : [mode];
  const abort = new AbortController();
  const signal = AbortSignal.any([abort.signal, AbortSignal.timeout(timeoutMs)]);
  const base = apiUrl.replace(/\/+$/, '');
  let satoshis = 0n;
  const detected = new Set<BitcoinFormat>();
  const visited = new Set<string>();
  try {
    for (const branchIndex of [0, 1]) {
      const branch = key.deriveChild(branchIndex);
      const scans = formats.map(type => ({ type, next: 0, gap: 0 }));
      // Interleave formats so they share one request budget. Stop each branch at 20 consecutive unused addresses.
      while (scans.some(scan => scan.gap < BITCOIN_GAP_LIMIT)) {
        signal.throwIfAborted();
        const batch = [];
        for (const scan of scans.filter(scan => scan.gap < BITCOIN_GAP_LIMIT)) {
          if (scan.next >= ADDRESS_LIMIT) throw new SourceError('bitcoin_scan_limit');
          const length = Math.min(Math.floor(BATCH_SIZE / formats.length), ADDRESS_LIMIT - scan.next, BITCOIN_GAP_LIMIT - scan.gap);
          for (let i = 0; i < length; i++) {
            const child = branch.deriveChild(scan.next++);
            const address = bitcoinAddress(child.publicKey!, scan.type);
            // Guard against an unexpected duplicate rather than silently distorting gap discovery.
            if (visited.has(address)) throw new SourceError('bitcoin_invalid_response');
            visited.add(address);
            batch.push({ scan, address });
          }
        }
        const stats = await Promise.all(batch.map(({ address }) => addressStats(base, address, fetchImpl, signal)));
        for (let index = 0; index < batch.length; index++) {
          const { scan } = batch[index];
          const { used, balance } = stats[index];
          scan.gap = used ? 0 : scan.gap + 1;
          if (used) detected.add(scan.type);
          satoshis += balance;
        }
      }
    }
    if (satoshis > MAX_SATOSHIS) throw new SourceError('bitcoin_invalid_response');
    const quantity = `${satoshis / 100_000_000n}.${String(satoshis % 100_000_000n).padStart(8, '0')}`;
    return { quantity, formats: BITCOIN_FORMATS.filter(type => detected.has(type)) };
  } catch (error) {
    if (error instanceof SourceError) throw error;
    throw new SourceError('bitcoin_unavailable');
  } finally {
    abort.abort();
  }
}

/** Refresh one wallet and prepare its observation for the same commit as the position and snapshot. */
export async function refreshBitcoinWallet(account: Account, state: StoredPortfolio, rpc: Rpc, transport: typeof fetch,
  priceTransport: typeof fetch, apiUrl: string | undefined, errors: (RefreshProblem & { accountId?: string; retryAfter?: string | null })[]): Promise<Observation | null> {
  const ownerId = account.ownerId;
  const [balance, prices] = await Promise.all([
    scanBitcoinAccount(account.bitcoinXpub!, account.bitcoinScanMode ?? 'auto', transport, 48_000, apiUrl)
      .catch(error => {
        errors.push({
          source: 'bitcoin', accountId: account.id, code: error instanceof SourceError ? error.code : 'bitcoin_unavailable',
          retryAfter: error instanceof SourceError ? error.retryAfter : null
        });
        return null;
      }),
    // A balance remains valid when the price source fails. Hourly quotes can value it later.
    fetchCryptoPrices([bitcoinInstrument], priceTransport).catch((): FetchedPrices => new Map())
  ]);
  if (!balance) return null;
  const current = state.accounts.find(row => row.id === account.id);
  if (!current || current.archived || current.version !== account.version) {
    errors.push({ source: 'bitcoin', accountId: account.id, code: 'account_changed' });
    return null;
  }
  const price = prices.get(bitcoinInstrument.id)?.quote;
  await rpc('store_quotes', { p_instruments: [bitcoinInstrument], p_quotes: price ? [price] : [] });
  if (!state.instruments.some(instrument => instrument.id === bitcoinInstrument.id)) state.instruments.push(bitcoinInstrument);
  const quotes = await rpc<Quote[]>('get_instrument_quotes', { p_instrument_ids: [bitcoinInstrument.id] });
  state.quotes = [...state.quotes.filter(quote => quote.instrumentId !== bitcoinInstrument.id), ...quotes];
  if (!quotes.length && Number(balance.quantity) > 0) errors.push({ source: 'crypto', symbol: 'BTC', code: 'crypto_unavailable' });

  const now = new Date().toISOString();
  const previous = state.positions.find(position => position.accountId === current.id && position.source === 'bitcoin' && !position.closed);
  const position: Position = {
    id: previous?.id ?? crypto.randomUUID(), ownerId, accountId: current.id, instrumentId: bitcoinInstrument.id,
    name: 'Bitcoin', assetType: 'crypto', kind: 'standard', direction: 'asset', quantity: balance.quantity,
    valuationMode: 'market', currency: 'USD', manualUnitPrice: null, manualTotalValue: null, chainId: null,
    protocol: null, pool: null, observedAt: now, priceObservedAt: null, observationId: crypto.randomUUID(),
    source: 'bitcoin', stale: false, note: '', unlockAt: null, withdrawalRestriction: '', closed: false,
    version: (previous?.version ?? 0) + 1
  };
  const observation: Observation = {
    id: position.observationId!, ownerId, accountId: current.id, positionId: position.id, source: 'bitcoin',
    observedAt: now, fetchedAt: now, sourceAge: null, parserVersion: 'esplora-v1', totalValueUsd: null,
    detailComplete: true, bitcoinFormats: balance.formats
  };
  if (previous) state.positions[state.positions.indexOf(previous)] = position;
  else state.positions.push(position);
  state.observations.push(observation);
  Object.assign(current, { observationId: observation.id, totalObservedAt: now, detailComplete: true, stale: false, version: current.version + 1 });
  return observation;
}
