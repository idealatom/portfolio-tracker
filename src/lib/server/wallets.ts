import { Decimal } from '../domain/decimal.ts';
import { mergeQuotes, newInstrument, quoteIndex } from '../domain/records.ts';
import { isUuid } from '../domain/validation.ts';
import type { Instrument, PortfolioData, Position, Quote } from '../domain/types.ts';
import { cryptoInstrument, pricesAgree } from './prices.ts';
import { debankSourceAgeMs } from '../domain/valuation.ts';
import type { RefreshProblem } from '../shared/refresh-errors.ts';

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
  if (!instrument) return null;
  // JSON restore gives the shared instrument a new UUID. Keep one price per network and token.
  return instruments.find(item => item.provider === instrument.provider && item.providerId === instrument.providerId
    && item.chainId === instrument.chainId && item.native === instrument.native && item.contractAddress === instrument.contractAddress) ?? instrument;
}

/**
 * Moves DeBank token holdings that DeBank still values to the shared market price: the amount stays from DeBank and the
 * DeBank value is kept as `sourceValueUsd` for the wallet reconciliation. A holding whose market value disagrees with
 * DeBank's own value stays on the DeBank value. Already market-priced holdings keep the market quote and flag a mismatch.
 * A sync has already incremented its own positions. Raise the version of any other affected holding once.
 */
export function priceWalletHoldings(state: PortfolioData, prices: FetchedPrices, syncedAccountId?: string) {
  const accounts = new Set(state.accounts.filter(account => account.source === 'debank' && !account.archived).map(account => account.id));
  const instruments: Instrument[] = [];
  const quotes: Quote[] = [];
  const mismatches: { accountId: string; symbol: string; code: 'price_mismatch' | 'market_price_mismatch' }[] = [];
  let converted = 0;
  let flagsChanged = false;
  const observations = new Map(state.observations.map(check => [check.id, check]));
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
    if (!instrument || !quote || quote.stale) continue;
    const check = position.observationId ? observations.get(position.observationId) : undefined;
    const sourceAge = check ? debankSourceAgeMs(check.sourceAge) : 0;
    if (sourceAge === null) continue;
    const balanceAt = Date.parse(check?.fetchedAt ?? position.observedAt) - sourceAge;
    const fetchedAt = Date.parse(quote.fetchedAt);
    // Only compare two fresh observations. Fetching an old market quote again cannot clear a warning.
    if (fetchedAt < balanceAt || fetchedAt - Math.min(balanceAt, Date.parse(quote.observedAt)) >= 3_600_000) continue;
    const bump = position.accountId !== syncedAccountId;
    if (!pricesAgree(source, new Decimal(position.quantity).times(quote.price).toFixed(), position.priceMismatch, position.debankRoundingUsd)) {
      mismatches.push({ accountId: position.accountId, symbol: position.name, code: market ? 'market_price_mismatch' : 'price_mismatch' });
      if (!position.priceMismatch) {
        position.priceMismatch = true;
        flagsChanged = true;
        if (bump) position.version++;
      }
      continue;
    }
    if (position.priceMismatch) {
      delete position.priceMismatch;
      flagsChanged = true;
      if (market && bump) position.version++;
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
      priceObservedAt: null, version: position.version + (bump ? 1 : 0) };
    converted++;
  }
  // Rebuild imported instruments from verified metadata. Imported labels never enter the shared catalog.
  const known = new Map(state.instruments.map(instrument => [instrument.id, instrument]));
  const accepted = quotes.filter(quote => quote.instrumentId && known.has(quote.instrumentId));
  for (const quote of accepted) {
    const token = known.get(quote.instrumentId!)!;
    if (isUuid(token.id) && token.provider === 'defillama') {
      const rebuilt = restoredToken(token, prices.get(token.id)?.symbol);
      if (rebuilt) instruments.push(rebuilt);
    }
  }
  return { instruments, quotes: accepted, mismatches, converted, changed: flagsChanged || converted > 0 || accepted.length > 0 };
}

function restoredToken(token: Instrument, symbol?: string | null): Instrument | null {
  const instrument = token.chainId ? cryptoInstrument({ ...token, symbol: symbol ?? '', iconUrl: null })
    : token.providerId === 'coingecko:bitcoin' ? newInstrument({ id: token.id, assetType: 'crypto', name: 'Bitcoin', symbol: 'BTC', provider: 'defillama', providerId: token.providerId }) : null;
  if (!instrument || instrument.providerId !== token.providerId || token.currency !== instrument.currency || token.quoteUnitFactor !== instrument.quoteUnitFactor) return null;
  return { ...instrument, id: token.id };
}

/** Check restored token identities before requesting either current or historical prices. */
export function verifiedTokens(tokens: Instrument[], errors: RefreshProblem[]) {
  return tokens.filter(token => {
    if (token.provider !== 'defillama' || !isUuid(token.id) || restoredToken(token)) return true;
    if (!errors.some(error => error.code === 'crypto_identity_changed' && error.symbol === token.symbol))
      errors.push({ source: 'crypto', code: 'crypto_identity_changed', symbol: token.symbol });
    return false;
  });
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
