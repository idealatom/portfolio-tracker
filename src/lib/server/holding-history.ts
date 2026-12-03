import { isTransferNote, supportsChainHistory, type HoldingHistory } from '../domain/holding-history.ts';
import { isDecimal, isIsoDate, isUuid } from '../domain/validation.ts';
import { RequestError } from '../shared/operations.ts';
import { fetchBitcoinHoldingHistory } from './bitcoin-history.ts';
import { NO_HISTORY, type Database } from './database.ts';
import { fetchEthereumHoldingHistory } from './ethereum-history.ts';
import { withBudget } from './http.ts';
import { cryptoInstrument, fetchDatedCryptoPrices } from './prices.ts';
import type { ServerConfig, StoredPortfolio } from './types.ts';

interface Preview {
  id: string;
  version: number;
  portfolioVersion: number;
  scanStart: string;
  expiresAt: number;
  source: 'bitcoin' | 'blockscout';
  points: HoldingHistory['points'];
}

/** Each server keeps at most 16 recent previews. Applying one reads only the rows that were shown to its owner. */
export function holdingHistoryActions(rpc: Database, config: ServerConfig, transport: typeof fetch) {
  const previews = new Map<string, Preview>();
  return async (ownerId: string, input: Record<string, unknown>) => {
    if (!isUuid(input.positionId)) throw new RequestError('INVALID_REQUEST', 'Choose a position.');
    const scope = { p_owner_id: ownerId, p_position_id: input.positionId };
    if (input.action === 'holding_history') return rpc('get_holding_history', scope);
    if (input.action === 'annotate_holding_transfer') {
      if (!isIsoDate(input.at) || typeof input.hash !== 'string' || !/^0x[\da-f]{64}$/i.test(input.hash)
        || !Number.isSafeInteger(input.logIndex) || Number(input.logIndex) < 0
        || (input.note !== null && !isTransferNote(input.note)) || (input.previous !== null && !isTransferNote(input.previous)))
        throw new RequestError('INVALID_REQUEST', 'Choose a saved transfer and enter a valid note.');
      return rpc('annotate_holding_transfer', { ...scope, p_at: input.at, p_hash: input.hash.toLowerCase(),
        p_log_index: input.logIndex, p_note: input.note, p_previous: input.previous });
    }
    if (input.action === 'save_holding_history') {
      if (!isIsoDate(input.at) || Date.parse(input.at) > Date.now() || !isDecimal(input.quantity)
        || (input.unitPriceUsd != null && !isDecimal(input.unitPriceUsd))) throw new RequestError('INVALID_REQUEST', 'Use a past date and nonnegative decimal amounts.');
      return rpc('store_holding_history', { ...scope, p_source: 'manual',
        p_points: [{ at: input.at, quantity: input.quantity, unitPriceUsd: input.unitPriceUsd ?? null }] });
    }

    const cacheKey = `${ownerId}:${input.positionId}`;
    if (input.action === 'backfill_holding_history') {
      const preview = previews.get(cacheKey);
      if (!preview || preview.id !== input.previewId || preview.expiresAt < Date.now())
        throw new RequestError('PREVIEW_EXPIRED', 'This preview has expired. Load a new preview before importing.', 409);
      return rpc('store_holding_history', { ...scope, p_source: preview.source, p_version: preview.version,
        p_scan_start: preview.scanStart, p_portfolio_version: preview.portfolioVersion, p_points: preview.points });
    }

    const scanStart = new Date().toISOString();
    const state = await rpc<StoredPortfolio>('get_portfolio', { p_owner_id: ownerId, ...NO_HISTORY });
    const position = state.positions.find(row => row.id === input.positionId);
    if (!position) throw new RequestError('NOT_FOUND', 'Position not found.', 404);
    const account = state.accounts.find(row => row.id === position.accountId);
    const instrument = position.privateInstrument ?? state.instruments.find(row => row.id === position.instrumentId);
    if (!account || !supportsChainHistory(position, account, instrument)) throw new RequestError('UNSUPPORTED_HISTORY', 'Choose a direct wallet holding on a supported network.', 422);

    if (account.kind === 'evm' && state.positions.some(other => {
      if (other.id === position.id || other.accountId !== account.id || other.closed || !instrument) return false;
      const identity = other.privateInstrument ?? state.instruments.find(row => row.id === other.instrumentId);
      return !!identity && supportsChainHistory(other, account, identity) && identity.chainId === instrument.chainId && identity.native === instrument.native
        && identity.contractAddress?.toLowerCase() === instrument.contractAddress?.toLowerCase();
    })) throw new RequestError('AMBIGUOUS_HISTORY', 'This wallet tracks the same token in several positions. Add dated balances to each position manually.', 422);
    const bitcoin = account.kind === 'bitcoin';
    const points = bitcoin ? await fetchBitcoinHoldingHistory(account, transport, config.bitcoinEsploraUrl)
      : await fetchEthereumHoldingHistory(account.address!, instrument!.contractAddress, transport, instrument!.chainId!);
    if (!points.length) throw new RequestError('EMPTY_HISTORY', 'No confirmed balance records were found for this holding.', 422);
    const marketInstrument = bitcoin ? instrument : cryptoInstrument(instrument!);
    let prices = new Map<string, string>();
    if (marketInstrument) {
      // A quote outage must not prevent saving verified quantities. A later import can fill missing prices.
      prices = await fetchDatedCryptoPrices(marketInstrument, points.map(point => point.at), withBudget(transport, 12_000)).catch(() => prices);
    }
    const source = bitcoin ? 'bitcoin' : 'blockscout';
    const proposed = points.map(point => ({ ...point, unitPriceUsd: prices.get(point.at) ?? null }));
    const valued = await rpc<HoldingHistory>('get_holding_history', { ...scope, p_source: source, p_points: proposed });
    const preview: Preview = { id: crypto.randomUUID(), version: position.version, portfolioVersion: state.version, scanStart,
      source, expiresAt: Date.now() + 5 * 60_000, points: valued.points };
    if ((previews.get(cacheKey)?.scanStart ?? '') > preview.scanStart)
      throw new RequestError('PREVIEW_EXPIRED', 'A more recent preview is available. Open the history preview again.', 409);
    for (const [key, cached] of previews) if (cached.expiresAt < Date.now()) previews.delete(key);
    previews.delete(cacheKey);
    if (previews.size >= 16) previews.delete(previews.keys().next().value!);
    previews.set(cacheKey, preview);
    return { ...valued, previewId: preview.id };
  };
}
