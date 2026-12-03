import { bitcoinAccountKey, bitcoinAddress, BITCOIN_FORMATS, BITCOIN_SYNC_INTERVAL_MS, type BitcoinFormat, type BitcoinScanMode } from '../domain/bitcoin.ts';
import { newInstrument, newObservation, newPosition } from '../domain/records.ts';
import type { Account, Quote } from '../domain/types.ts';
import type { SyncContext, SyncOutcome } from './types.ts';
import { fetchCryptoPrices } from './prices.ts';
import type { FetchedPrices } from './wallets.ts';
import { fetchJson, SourceError, sourceProblem, withBudget } from './http.ts';

const BITCOIN_GAP_LIMIT = 20;
const ADDRESS_LIMIT = 200; // Per format and branch. A scan that reaches this cap without a full gap fails.
const BATCH_SIZE = 8;
const MAX_SATOSHIS = 2_100_000_000_000_000n;

const bitcoinInstrument = newInstrument({
  id: 'defillama:bitcoin:native', assetType: 'crypto', name: 'Bitcoin', symbol: 'BTC', provider: 'defillama', providerId: 'coingecko:bitcoin'
});

export const bitcoinExplorerUrl = (url?: string) => (url?.trim() || 'https://blockstream.info/api').replace(/\/+$/, '');

export function bitcoinQuantity(satoshis: bigint) {
  return `${satoshis / 100_000_000n}.${String(satoshis % 100_000_000n).padStart(8, '0')}`;
}

async function addressStats(base: string, address: string, fetchImpl: typeof fetch, signal: AbortSignal) {
  const body = await fetchJson(fetchImpl, `${base}/address/${address}`, { source: 'bitcoin', maxBytes: 8_192, init: { signal, headers: { accept: 'application/json' } } });
  try {
    const { address: reported, chain_stats: { tx_count: transactions, funded_txo_sum: funded, spent_txo_sum: spent } } = body as { address: unknown; chain_stats: Record<string, number> };
    if (reported !== address || ![transactions, funded, spent].every(value => Number.isSafeInteger(value) && value >= 0)
      || spent > funded || (transactions === 0 && funded !== 0)) throw new Error();
    return { transactions, funded: BigInt(funded), spent: BigInt(spent) };
  } catch { throw new SourceError('bitcoin_invalid_response'); }
}

export async function scanBitcoinAccount(xpub: string, mode: BitcoinScanMode, fetchImpl: typeof fetch, timeoutMs: number, apiUrl?: string) {
  const { key, format } = bitcoinAccountKey(xpub);
  const formats = format ? [format] : mode === 'auto' ? BITCOIN_FORMATS : [mode];
  const abort = new AbortController();
  const signal = AbortSignal.any([abort.signal, AbortSignal.timeout(timeoutMs)]);
  const base = bitcoinExplorerUrl(apiUrl);
  let satoshis = 0n;
  const detected = new Set<BitcoinFormat>();
  const active = new Map<string, { transactions: number; funded: bigint; spent: bigint }>();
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
          const { scan, address } = batch[index];
          const statsForAddress = stats[index];
          const used = statsForAddress.transactions > 0;
          scan.gap = used ? 0 : scan.gap + 1;
          if (used) {
            detected.add(scan.type);
            active.set(address, statsForAddress);
          }
          satoshis += statsForAddress.funded - statsForAddress.spent;
        }
      }
    }
    if (satoshis > MAX_SATOSHIS) throw new SourceError('bitcoin_invalid_response');
    return { active, quantity: bitcoinQuantity(satoshis), formats: BITCOIN_FORMATS.filter(type => detected.has(type)) };
  } catch (error) {
    if (error instanceof SourceError) throw error;
    throw new SourceError('bitcoin_unavailable');
  } finally {
    abort.abort();
  }
}

/**
 * Scans one wallet once a day, or when asked for by name, and prepares its observation for the same commit as the
 * position and snapshot.
 */
export async function refreshBitcoinWallet(account: Account, { state, rpc, transport, config, errors, requested }: SyncContext): Promise<SyncOutcome> {
  const due = !account.totalObservedAt || Date.now() - Date.parse(account.totalObservedAt) >= BITCOIN_SYNC_INTERVAL_MS;
  if (!requested && !(due && await rpc<boolean>('claim_quote_refresh', { p_source: `bitcoin:${account.id}` }))) return {};
  const ownerId = account.ownerId;
  const [balance, prices] = await Promise.all([
    scanBitcoinAccount(account.bitcoinXpub!, account.bitcoinScanMode ?? 'auto', transport, 48_000, config.bitcoinEsploraUrl)
      .catch(error => { errors.push(sourceProblem('bitcoin', error, 'bitcoin_unavailable', { accountId: account.id })); return null; }),
    // A balance remains valid when the price source fails. Hourly quotes can value it later.
    fetchCryptoPrices([bitcoinInstrument], withBudget(transport, 10_000)).catch((): FetchedPrices => new Map())
  ]);
  if (!balance) return {};
  const current = state.accounts.find(row => row.id === account.id);
  if (!current || current.archived || current.version !== account.version) {
    errors.push({ source: 'bitcoin', accountId: account.id, code: 'account_changed' });
    return {};
  }
  const price = prices.get(bitcoinInstrument.id)?.quote;
  await rpc('store_quotes', { p_instruments: [bitcoinInstrument], p_quotes: price ? [price] : [] });
  if (!state.instruments.some(instrument => instrument.id === bitcoinInstrument.id)) state.instruments.push(bitcoinInstrument);
  const quotes = await rpc<Quote[]>('get_instrument_quotes', { p_instrument_ids: [bitcoinInstrument.id] });
  state.quotes = [...state.quotes.filter(quote => quote.instrumentId !== bitcoinInstrument.id), ...quotes];
  if (!quotes.length && Number(balance.quantity) > 0) errors.push({ source: 'crypto', symbol: 'BTC', code: 'crypto_unavailable' });

  const now = new Date().toISOString();
  const previous = state.positions.find(position => position.accountId === current.id && position.source === 'bitcoin' && !position.closed);
  const position = newPosition({
    id: previous?.id ?? crypto.randomUUID(), ownerId, accountId: current.id, instrumentId: bitcoinInstrument.id, name: 'Bitcoin',
    assetType: 'crypto', quantity: balance.quantity, valuationMode: 'market', observedAt: now, observationId: crypto.randomUUID(),
    source: 'bitcoin', version: (previous?.version ?? 0) + 1
  });
  const observation = newObservation({
    id: position.observationId!, ownerId, accountId: current.id, positionId: position.id, source: 'bitcoin',
    observedAt: now, fetchedAt: now, parserVersion: 'esplora-v1', detailComplete: true, bitcoinFormats: balance.formats
  });
  if (previous) state.positions[state.positions.indexOf(previous)] = position;
  else state.positions.push(position);
  state.observations.push(observation);
  Object.assign(current, { observationId: observation.id, totalObservedAt: now, detailComplete: true, stale: false, version: current.version + 1 });
  return { observations: [observation] };
}
