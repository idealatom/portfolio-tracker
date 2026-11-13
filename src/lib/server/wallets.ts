import { Decimal } from '../domain/decimal.ts';
import type { Instrument, PortfolioData, Position, Quote } from '../domain/types.ts';
import { cryptoInstrument, pricesAgree } from './prices.ts';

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
 * DeBank's own value stays on the DeBank value and is reported, since that points to a wrong token match.
 * Mutates `state`; `bump` raises each converted position's version for a commit that did not already raise it.
 */
export function priceWalletHoldings(state: PortfolioData, prices: FetchedPrices, options: { accountId?: string; bump: boolean }) {
  const accounts = new Set(state.accounts.filter(account => account.source === 'debank' && !account.archived && (!options.accountId || account.id === options.accountId)).map(account => account.id));
  const instruments: Instrument[] = [];
  const quotes: Quote[] = [];
  const mismatches: { accountId: string; symbol: string }[] = [];
  let converted = 0;
  const latest = (instrumentId: string) => state.quotes.filter(quote => quote.instrumentId === instrumentId && quote.kind !== 'fx')
    .sort((left, right) => Date.parse(right.observedAt) - Date.parse(left.observedAt))[0];
  for (const fetched of prices.values()) {
    const current = latest(fetched.quote.instrumentId!);
    if (!current || Date.parse(fetched.quote.observedAt) >= Date.parse(current.observedAt)) {
      state.quotes = [...state.quotes.filter(quote => quote.id !== fetched.quote.id), fetched.quote];
      quotes.push(fetched.quote);
    }
  }
  for (const [index, position] of state.positions.entries()) {
    if (position.source !== 'debank' || position.closed || position.stale || !accounts.has(position.accountId) || position.valuationMode !== 'manual_total'
      || position.manualTotalValue === null || position.quantity === null || !new Decimal(position.quantity).gt(0)) continue;
    const instrument = walletInstrument(position, state.instruments);
    const quote = instrument ? latest(instrument.id) : undefined;
    if (!instrument || !quote) continue;
    if (!pricesAgree(position.manualTotalValue, new Decimal(position.quantity).times(quote.price).toFixed())) {
      mismatches.push({ accountId: position.accountId, symbol: position.name });
      continue;
    }
    if (!state.instruments.some(item => item.id === instrument.id)) {
      const symbol = prices.get(instrument.id)?.symbol;
      const shared = symbol ? { ...instrument, name: symbol, symbol } : instrument;
      state.instruments.push(shared);
      instruments.push(shared);
    }
    const { privateInstrument: _private, ...rest } = position;
    state.positions[index] = { ...rest, instrumentId: instrument.id, valuationMode: 'market', manualTotalValue: null, sourceValueUsd: position.manualTotalValue,
      priceObservedAt: null, version: position.version + (options.bump ? 1 : 0) };
    converted++;
  }
  return { instruments, quotes, mismatches, converted };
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
