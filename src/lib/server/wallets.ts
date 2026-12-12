import { Decimal } from '../domain/decimal.ts';
import { mergeQuotes, newInstrument, quoteIndex } from '../domain/records.ts';
import { isUuid } from '../domain/validation.ts';
import type { Instrument, PortfolioData, Position, Quote } from '../domain/types.ts';
import { cryptoInstrument, pricesAgree } from './prices.ts';
import type { Database } from './database.ts';
import type { StoredPortfolio } from './types.ts';

export type FetchedPrices = Map<string, { quote: Quote; symbol: string | null }>;

/** DeBank panel labels that mean the holding cannot be withdrawn now, such as Locked or Vesting. */
export function lockedByLabel(pool: string | null | undefined): boolean {
  return /\b(?:lock(?:ed|s)?|vesting|vested)\b/i.test(pool ?? '');
}

/** The market instrument of a DeBank token position, whether it is still valued by DeBank or already by the market. */
export function walletInstrument(position: Position, instruments: Instrument[]): Instrument | null {
  if (position.instrumentId) return instruments.find(item => item.id === position.instrumentId) ?? null;
  const token = position.privateInstrument;
  if (!token || token.assetType !== 'crypto') return null;
  const instrument = cryptoInstrument({ chainId: token.chainId, contractAddress: token.contractAddress, native: token.native, symbol: token.symbol, iconUrl: token.iconUrl });
  return instrument ? instruments.find(item => item.id === instrument.id) ?? instrument : null;
}

/**
 * Moves DeBank token holdings that DeBank still values to the shared market price: the amount stays from DeBank and the
 * DeBank value is kept as `sourceValueUsd` for the wallet reconciliation. A holding whose market value disagrees with
 * DeBank's own value stays on the DeBank value. Already market-priced holdings keep the market quote and flag a mismatch.
 * Mutates `state`; `bump` raises each converted position's version for a commit that did not already raise it.
 */
export function priceWalletHoldings(state: PortfolioData, prices: FetchedPrices, options: { accountId?: string; bump: boolean }) {
  const accounts = new Set(state.accounts.filter(account => account.source === 'debank' && !account.archived && (!options.accountId || account.id === options.accountId)).map(account => account.id));
  const instruments: Instrument[] = [];
  const quotes: Quote[] = [];
  const mismatches: { accountId: string; symbol: string; code: 'price_mismatch' | 'market_price_mismatch' }[] = [];
  let converted = 0;
  let flagsChanged = false;
  const saved = quoteIndex(state.quotes);
  for (const fetched of prices.values()) {
    const current = saved.market(fetched.quote.instrumentId);
    if (!current || Date.parse(fetched.quote.observedAt) >= Date.parse(current.observedAt)) {
      quotes.push(fetched.quote);
    }
  }
  state.quotes = mergeQuotes(state.quotes, quotes);
  const latest = quoteIndex(quotes);
  for (const [index, position] of state.positions.entries()) {
    if (position.source !== 'debank' || position.closed || position.stale || !accounts.has(position.accountId)
      || !position.quantity || !new Decimal(position.quantity).gt(0)) continue;
    const market = position.valuationMode === 'market';
    if (!market && position.valuationMode !== 'manual_total') continue;
    const source = market ? position.sourceValueUsd : position.manualTotalValue;
    if (source == null) continue;
    const instrument = walletInstrument(position, state.instruments);
    const quote = instrument ? latest.market(instrument.id) : undefined;
    // A cached quote, a stale quote or an expired daily balance cannot resolve a warning.
    if (!instrument || !quote || quote.stale || Date.parse(quote.fetchedAt) - Date.parse(position.observedAt) >= 86_400_000) continue;
    if (!pricesAgree(source, new Decimal(position.quantity).times(quote.price).toFixed(), position.priceMismatch)) {
      mismatches.push({ accountId: position.accountId, symbol: position.name, code: market ? 'market_price_mismatch' : 'price_mismatch' });
      if (!position.priceMismatch) {
        position.priceMismatch = true;
        flagsChanged = true;
        if (options.bump) position.version++;
      }
      continue;
    }
    if (position.priceMismatch) {
      delete position.priceMismatch;
      flagsChanged = true;
      if (market && options.bump) position.version++;
    }
    if (market) continue;
    if (!state.instruments.some(item => item.id === instrument.id)) {
      const symbol = prices.get(instrument.id)?.symbol;
      const shared = symbol ? { ...instrument, name: symbol, symbol } : instrument;
      state.instruments.push(shared);
      instruments.push(shared);
    }
    const { privateInstrument: _private, ...rest } = position;
    state.positions[index] = { ...rest, instrumentId: instrument.id, valuationMode: 'market', manualTotalValue: null, sourceValueUsd: source,
      priceObservedAt: null, version: position.version + (options.bump ? 1 : 0) };
    converted++;
  }
  return { instruments, quotes, mismatches, converted, flagsChanged };
}

/** Prices wallet holdings with `prices` and stores the shared instruments and quotes, before the portfolio commit. */
export async function storeWalletPrices(state: StoredPortfolio, prices: FetchedPrices, scope: { accountId?: string; bump: boolean }, rpc: Database) {
  const priced = priceWalletHoldings(state, prices, scope);
  const known = new Map(state.instruments.map(instrument => [instrument.id, instrument]));
  const quotes = priced.quotes.filter(quote => quote.instrumentId && known.has(quote.instrumentId));
  // Restores remap IDs to UUIDs. Rebuild the shared metadata from the verified provider key,
  // keeping the ID referenced by the holding. Imported labels and prices never enter the shared catalog.
  for (const quote of quotes) {
    const token = known.get(quote.instrumentId!)!;
    if (!isUuid(token.id) || token.provider !== 'defillama') continue;
    const symbol = prices.get(token.id)?.symbol;
    const instrument = token.chainId ? cryptoInstrument({ chainId: token.chainId, contractAddress: token.contractAddress, native: token.native, symbol: symbol ?? '' })
      : token.providerId === 'coingecko:bitcoin' ? newInstrument({ id: token.id, assetType: 'crypto', name: 'Bitcoin', symbol: 'BTC', provider: 'defillama', providerId: token.providerId }) : null;
    if (!instrument || instrument.providerId !== token.providerId || token.currency !== instrument.currency || token.quoteUnitFactor !== instrument.quoteUnitFactor)
      throw new Error('Restored token metadata does not match its price source.');
    priced.instruments.push({ ...instrument, id: token.id });
  }
  if (quotes.length || priced.instruments.length) await rpc('store_quotes', { p_quotes: quotes, p_instruments: priced.instruments });
  return { ...priced, changed: priced.flagsChanged || priced.converted > 0 || quotes.length > 0 };
}

/** Market instruments of open DeBank holdings and the DeBank-valued tokens that could move to a market price. */
export function walletPriceCandidates(state: PortfolioData): Instrument[] {
  const accounts = new Set(state.accounts.filter(account => account.source === 'debank' && !account.archived).map(account => account.id));
  const found = new Map<string, Instrument>();
  for (const position of state.positions) {
    if (position.source !== 'debank' || position.closed || !accounts.has(position.accountId) || !['market', 'manual_total'].includes(position.valuationMode)) continue;
    const instrument = walletInstrument(position, state.instruments);
    if (instrument?.provider === 'defillama') found.set(instrument.id, instrument);
  }
  return [...found.values()];
}
