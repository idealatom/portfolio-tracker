import { Decimal } from './decimal.ts';
import { instrumentIdentity } from './validation.ts';
import { fingerprint, quoteIndex, type QuoteIndex } from './records.ts';
import type { Account, AssetClass, AssetType, Instrument, Observation, PortfolioData, PortfolioValuation, Position, PriceReminder, Quote, ValuedItem, ValuationGroup } from './types.ts';

function olderThan(date: string | null | undefined, now: string, days: number | null): boolean {
  return days !== null && date != null && Date.parse(now) - Date.parse(date) >= days * 86400000;
}

/**
 * Whether a market price needs a look. The source flags a price that is behind its market when it fetches it, so a
 * delayed or live price stays current while the market is closed as long as it was checked within a day. A last close
 * may wait a week, and so may any price, however recently it was checked.
 */
function marketPriceStale(quote: Quote | undefined, now: string): boolean {
  return !!quote && (quote.stale || olderThan(quote.observedAt, now, 7) || (quote.kind !== 'close' && olderThan(quote.fetchedAt, now, 1)));
}

const reminderDays: Record<PriceReminder, number | null> = { weekly: 7, monthly: 30, quarterly: 90, yearly: 365, never: null };

/** Days before a hand-entered value needs confirmation, or null when reminders are off. */
export function confirmationDays(assetType: AssetType, reminder?: PriceReminder): number | null {
  if (reminder !== undefined) return reminderDays[reminder];
  return assetType === 'private' || assetType === 'other' ? reminderDays.quarterly : reminderDays.weekly;
}

/** Whether the owner's own figure prices a position: a hand-entered price or total, or the entry price of a holding without a market quote. */
export function pricedByHand(position: Pick<Position, 'valuationMode' | 'instrumentId' | 'entryPrice'>, quotes: QuoteIndex): boolean {
  return position.valuationMode === 'manual_price' || position.valuationMode === 'manual_total'
    || (position.valuationMode === 'market' && position.entryPrice !== undefined && !quotes.market(position.instrumentId));
}

// Plain fiat-pegged tokens by symbol and peg currency. Yield-bearing wrappers (sUSDe, sDAI) stay crypto.
const stablecoins: Record<string, string> = Object.fromEntries([
  ...'USDC USDT USDT0 DAI USDS USDE FDUSD PYUSD TUSD USDP GUSD BUSD USDBC FRAX FRXUSD LUSD BOLD GHO CRVUSD DOLA USD0 USD1 RLUSD USDG USDTB AUSD USDF FEUSD USDHL USDXL'
    .split(' ').map(symbol => [symbol, 'USD']),
  ...'EURC EURE EURS EURCV EURA'.split(' ').map(symbol => [symbol, 'EUR'])
]);

/** A known stablecoin symbol whose value is within 3% of its peg; depegged or spoofed tokens stay crypto. */
function isStablecoin(symbol: string | null | undefined, unitPriceUsd: string | null, pegUsd: (currency: string) => string | null): boolean {
  const peg = symbol ? stablecoins[symbol.toUpperCase().replace('₮', 'T').replace(/\.E$/, '')] : undefined;
  const rate = peg ? pegUsd(peg) : null;
  return rate !== null && unitPriceUsd !== null && new Decimal(unitPriceUsd).div(rate).minus(1).abs().lte('0.03');
}

const typeClasses: Record<AssetType, AssetClass> = { cash: 'cash', equity: 'equity', fund: 'equity', crypto: 'crypto', private: 'private', other: 'other' };

/** Class implied by the asset type alone, for positions without a current valuation (closed or archived). */
export function assetClassOfType(type: AssetType): AssetClass {
  return typeClasses[type];
}

/** Allocation class of a valued item, also for snapshots saved before the class was recorded. */
export function itemAssetClass(item: Pick<ValuedItem, 'assetClass' | 'category' | 'accountKind'>): AssetClass {
  if (item.assetClass) return item.assetClass;
  if (item.category === 'deposits') return 'cash';
  if (item.category === 'unallocated') return item.accountKind === 'evm' ? 'crypto' : 'other';
  return typeClasses[item.category];
}

export function aggregatePrecision(items: readonly (Pick<ValuedItem, 'precision' | 'roundingErrorUsd'> & { source?: ValuedItem['source'] })[]): Pick<Observation, 'precision' | 'roundingErrorUsd'> {
  const rounded = items.filter(item => item.precision === 'rounded' || item.precision === 'less_than' || item.source === 'debank');
  if (!rounded.length) return {};
  return { precision: 'rounded', roundingErrorUsd: rounded.some(item => item.roundingErrorUsd == null) ? null
    : rounded.reduce((sum, item) => sum.plus(item.roundingErrorUsd!), new Decimal(0)).toFixed() };
}

/** How far listed rows may miss a source total through display rounding and dust: $1, 0.5% of the total, or the stated rounding. */
export function reconciliationTolerance(totalUsd: string, roundingErrorUsd?: string | null): string {
  return Decimal.max(1, new Decimal(totalUsd).abs().times('0.005'), roundingErrorUsd ?? 0).toFixed();
}

function reconciles(total: Pick<ValuedItem, 'valueUsd' | 'roundingErrorUsd'>, remainderUsd: string): boolean {
  return total.valueUsd !== null && new Decimal(remainderUsd).abs().lte(reconciliationTolerance(total.valueUsd, total.roundingErrorUsd));
}

/** The part of an account total that its positions leave unexplained beyond rounding, or null when they add up. */
export function unitemizedRemainder(valuation: Pick<PortfolioValuation, 'items'>, accountId: string): ValuedItem | null {
  const total = valuation.items.find(item => item.kind === 'account_total' && item.accountId === accountId);
  const remainder = valuation.items.find(item => item.kind === 'unallocated' && item.accountId === accountId);
  // A wallet valued by its positions names its remainder when the DeBank rows missed the DeBank total.
  if (!total) return remainder?.name === 'Not itemized' && remainder.valueUsd !== null ? remainder : null;
  return total && remainder?.valueUsd != null && total.valueUsd !== null && !reconciles(total, remainder.valueUsd) ? remainder : null;
}

export function debankSourceAgeMs(sourceAge: Observation['sourceAge'] | undefined): number | null {
  const age = sourceAge?.trim().toLowerCase();
  if (age === 'just now') return 0;
  const match = age?.match(/^(\d+(?:\.\d+)?)\s*(secs?|seconds?|mins?|minutes?|hrs?|hours?|days?)\s+ago$/);
  if (!match) return null;
  const unitMs = match[2].startsWith('s') ? 1000 : match[2].startsWith('m') ? 60000 : match[2].startsWith('h') ? 3600000 : 86400000;
  const milliseconds = Number(match[1]) * unitMs;
  return Number.isFinite(milliseconds) ? milliseconds : null;
}

export function debankObservationStale(observation: Observation | undefined, now = new Date().toISOString()): boolean {
  const sourceAgeMs = debankSourceAgeMs(observation?.sourceAge);
  if (!observation || sourceAgeMs === null) return true;
  const elapsed = Date.parse(now) - Date.parse(observation.fetchedAt);
  return !Number.isFinite(elapsed) || elapsed < 0 || sourceAgeMs + elapsed >= 86400000;
}

export function normalizeFx(rate: string, direction: 'usd_per_currency' | 'currency_per_usd'): string {
  const value = new Decimal(rate);
  if (!value.isFinite() || !value.gt(0)) throw new Error('Exchange rate must be positive');
  return (direction === 'currency_per_usd' ? new Decimal(1).dividedBy(value) : value).toFixed();
}

export function compositionKey(items: ValuedItem[]): string {
  const composition = items.filter(item => item.includedInTotal)
    .map(item => [item.key, item.accountId, item.instrumentKey, item.category, item.direction])
    .sort((a, b) => String(a[0]).localeCompare(String(b[0])));
  return fingerprint(composition);
}

export function isPositionLocked(position: Position, now = new Date().toISOString()): boolean {
  return !position.closed && (position.unlockAt !== null ? Date.parse(position.unlockAt) > Date.parse(now) : position.locked === true);
}

/** Values one position. Callers valuing many positions pass a `quoteIndex` of the quotes, built once. */
export function evaluatePosition(position: Position, instruments: Instrument[], quotes: readonly Quote[] | QuoteIndex, now = new Date().toISOString()) {
  const instrument = instruments.find(item => item.id === position.instrumentId) ?? position.privateInstrument;
  return valuePosition(position, instrument, 'market' in quotes ? quotes : quoteIndex(quotes), now);
}

function valuePosition(position: Position, instrument: Instrument | undefined, quotes: QuoteIndex, now: string) {
  const market = quotes.market(position.instrumentId);
  const manualPrice = pricedByHand(position, quotes);
  const entryFallback = manualPrice && position.valuationMode === 'market';
  // A DeBank holding keeps DeBank's value until its token has a market quote, or when the token has none.
  const debankValue = position.source === 'debank' && (position.valuationMode === 'manual_total' || (position.valuationMode === 'market' && !market));
  const currency = position.valuationMode === 'market' && !entryFallback ? instrument?.currency ?? position.currency : position.currency;
  const fx = quotes.fx(currency);
  const fxRate = currency === 'USD' ? '1' : fx?.price ?? null;
  const unitPrice = entryFallback ? position.entryPrice ?? null : position.valuationMode === 'fx' ? '1' : position.valuationMode === 'market' ? market?.price ?? null : position.valuationMode === 'manual_price' ? position.manualUnitPrice : null;
  const quoteUnitFactor = entryFallback || position.valuationMode === 'fx' || position.valuationMode === 'manual_total' ? '1' : instrument?.quoteUnitFactor ?? '1';
  const priceObservedAt = debankValue ? position.priceObservedAt : entryFallback ? position.priceObservedAt ?? position.observedAt : position.valuationMode === 'market' ? market?.observedAt ?? null : position.valuationMode === 'fx' ? (currency === 'USD' ? position.observedAt : fx?.observedAt ?? null) : position.priceObservedAt ?? position.observedAt;
  let value: InstanceType<typeof Decimal> | null = null;
  if (position.closed || (position.valuationMode !== 'manual_total' && position.quantity !== null && new Decimal(position.quantity).isZero())) value = new Decimal(0);
  else if (position.valuationMode === 'manual_total' && position.manualTotalValue !== null) value = new Decimal(position.manualTotalValue);
  else if (debankValue && position.sourceValueUsd !== undefined) value = new Decimal(position.sourceValueUsd);
  else if (position.quantity !== null && unitPrice !== null) value = new Decimal(position.quantity).times(unitPrice).times(quoteUnitFactor);
  const localValue = value;
  if (value !== null && !value.isZero()) value = fxRate === null ? null : value.times(fxRate);
  if (value !== null && position.direction === 'liability') value = value.negated();
  const romansonValue = position.source === 'romanson' && position.valuationMode !== 'market';
  const displayCurrency = position.valuationMode === 'market' ? position.currency : currency;
  const displayFx = displayCurrency === currency ? fx : quotes.fx(displayCurrency);
  const displayRate = displayCurrency === 'USD' ? '1' : displayFx?.price ?? null;
  const fxStale = (currency !== 'USD' && (!!fx?.stale || olderThan(fx?.observedAt, now, 7)))
    || ((Number(position.feePercent) > 0 || Number(position.profitFeePercent) > 0) && displayCurrency !== 'USD' && (!!displayFx?.stale || olderThan(displayFx?.observedAt, now, 7)));
  const staleSyncedAmount = position.source !== 'manual' && position.stale
    || ((position.source === 'bitcoin' || position.source === 'binance' || position.source === 'romanson') && olderThan(position.observedAt, now, 1));
  const staleWithoutFx = position.stale || staleSyncedAmount
    || (position.valuationMode === 'market' && !(position.source === 'bitcoin' && value?.isZero()) && marketPriceStale(market, now))
    || (manualPrice && olderThan(priceObservedAt, now, position.source === 'manual' ? confirmationDays(position.assetType, position.priceReminder) : 1));
  let investment;
  if (position.entryPrice !== undefined) {
    const invested = new Decimal(position.closed ? '0' : position.quantity ?? '0').times(position.entryPrice);
    const grossValue = displayCurrency === currency ? localValue : value?.isZero() ? value : value !== null && displayRate !== null ? value.div(displayRate) : null;
    const fee = invested.times(position.feePercent ?? '0').div(100);
    const profitFee = !Number(position.profitFeePercent) ? new Decimal(0) : grossValue === null ? null : Decimal.max(grossValue.minus(invested), 0).times(position.profitFeePercent!).div(100);
    const netValue = grossValue !== null && profitFee !== null ? grossValue.minus(fee).minus(profitFee) : null;
    const totalFee = profitFee === null ? null : fee.plus(profitFee);
    if (totalFee === null) value = null;
    else if (!totalFee.isZero()) value = value !== null && displayRate !== null ? value.minus(totalFee.times(displayRate)) : null;
    const profit = netValue?.minus(invested) ?? null;
    investment = { invested: invested.toFixed(), grossValue: grossValue?.toFixed() ?? null, fee: fee.toFixed(), profitFee: profitFee?.toFixed() ?? null, netValue: netValue?.toFixed() ?? null, profit: profit?.toFixed() ?? null, roiPercent: profit !== null && invested.gt(0) ? profit.div(invested).times(100).toFixed() : null };
  }
  // Convert the displayed unit price, keeping USD valuation in the source currency to avoid round-trip rounding.
  const displayPrice = displayCurrency === currency ? unitPrice : unitPrice !== null && fxRate !== null && displayRate !== null
    ? new Decimal(unitPrice).times(fxRate).div(displayRate).toFixed() : null;
  return {
    investment,
    valueUsd: value?.toFixed() ?? null, unitPrice: displayPrice, quoteUnitFactor, fxRate: displayRate, fxObservedAt: displayCurrency === 'USD' ? null : displayFx?.observedAt ?? null, fxDataDate: displayCurrency === 'USD' ? null : displayFx?.dataDate ?? null, currency: displayCurrency, priceObservedAt, stale: staleWithoutFx || fxStale,
    ...(staleSyncedAmount ? { staleSyncedAmount: true } : {}),
    ...(fxStale && !staleWithoutFx ? { staleFxOnly: true } : {}),
    priceKind: (debankValue || romansonValue ? 'delayed' : manualPrice ? 'manual' : position.valuationMode === 'fx' ? 'fx' : market?.kind ?? 'missing') as ValuedItem['priceKind'],
    source: (debankValue ? 'debank' : manualPrice && !romansonValue ? 'manual' : 'market') as ValuedItem['source'],
    instrumentIdentity: instrument ? instrumentIdentity(instrument) : null,
  };
}

/**
 * What a DeBank wallet's total counts beyond its listed rows at the last sync: hidden dust ("Other tokens"), or rows the
 * page did not show ("Not itemized"). It keeps DeBank's value until the next sync, so the wallet adds up to DeBank's total
 * at sync time and then moves with market prices.
 */
/** What every item that stands for a whole account, or for the part of it no position explains, has in common: USD, no position or instrument. */
function accountItem(account: Account) {
  return { accountId: account.id, accountName: account.name, accountKind: account.kind, positionId: null, instrumentId: null, instrumentKey: null,
    chainId: null, protocol: null, quantity: null, unitPrice: null, quoteUnitFactor: '1', fxRate: '1', currency: 'USD' } as const;
}

/** The unexplained crypto part of a wallet: counted in its total and its allocation. */
const cryptoRemainder = (account: Account) => ({ ...accountItem(account), key: `unallocated:${account.id}`, assetType: 'crypto', category: 'crypto',
  assetClass: 'crypto', kind: 'unallocated', includedInTotal: true, includedInAllocation: true } as const);

function walletRemainder(data: PortfolioData, account: Account, adjustedTotal: string | null, now: string): ValuedItem | null {
  if (account.source !== 'debank') return null;
  const observation = data.observations.find(row => row.id === account.observationId);
  const base = { ...cryptoRemainder(account), observedAt: observation?.observedAt ?? null, priceObservedAt: account.totalObservedAt, priceKind: 'delayed', source: 'debank',
    stale: account.stale || debankObservationStale(observation, now) } as const;
  // Until the first sync the wallet's value is unknown, not zero.
  if (adjustedTotal === null || !account.observationId) return { ...base, name: 'Not itemized', direction: 'asset', availability: 'unknown', valueUsd: null };
  const itemized = data.positions.filter(position => position.accountId === account.id && position.source === 'debank' && !position.closed && position.observationId === account.observationId)
    .reduce((sum, position) => {
      const value = position.valuationMode === 'manual_total' ? position.manualTotalValue : position.sourceValueUsd ?? null;
      return value === null ? sum : sum.plus(position.direction === 'liability' ? new Decimal(value).negated() : value);
    }, new Decimal(0));
  const remainder = new Decimal(adjustedTotal).minus(itemized);
  const total = { valueUsd: account.totalValueUsd, roundingErrorUsd: observation?.roundingErrorUsd };
  const explained = reconciles(total, remainder.toFixed());
  // Within the rounding tolerance a negative remainder is display rounding, not a holding.
  if (remainder.isZero() || (explained && remainder.isNegative())) {
    return account.unverifiedZeroAt ? { ...base, name: 'Unverified wallet balance', direction: 'asset', availability: 'unknown', valueUsd: null, stale: true } : null;
  }
  return {
    ...base, name: explained ? 'Other tokens' : 'Not itemized', direction: remainder.isNegative() ? 'liability' : 'asset',
    availability: explained ? 'available' : 'unknown', valueUsd: remainder.toFixed(),
    ...(observation?.precision ? { precision: observation.precision, roundingErrorUsd: observation.roundingErrorUsd } : { precision: 'rounded' as const })
  };
}

export function evaluatePortfolio(data: PortfolioData, now = new Date().toISOString()): PortfolioValuation {
  const items: ValuedItem[] = [];
  const quotes = quoteIndex(data.quotes);
  const instruments = new Map(data.instruments.map(instrument => [instrument.id, instrument]));
  const observationsById = new Map(data.observations.map(observation => [observation.id, observation]));
  const pegUsd = (currency: string) => currency === 'USD' ? '1' : quotes.fx(currency)?.price ?? null;
  for (const account of data.accounts.filter(account => !account.archived)) {
    const accountItems: ValuedItem[] = [];
    // Keep the ambiguous page from moving a proven outflow into "Not itemized".
    // The adjustment expires with the original DeBank total. Its unitemized holdings keep their original value and age.
    let adjustedTotal = account.totalValueUsd;
    if (account.source === 'debank' && adjustedTotal !== null && account.observationId) {
      for (const position of data.positions) {
        if (position.accountId !== account.id || !position.observationId) continue;
        const proof = observationsById.get(position.observationId);
        const balance = position.closed ? proof?.onchainZero : proof?.onchainBalance;
        if (proof?.positionId === position.id && proof.accountId === account.id && balance?.debankObservationId === account.observationId)
          adjustedTotal = new Decimal(adjustedTotal).minus(balance.previousValueUsd).toFixed();
      }
    }
    for (const position of data.positions.filter(position => position.accountId === account.id && !position.closed)) {
      const instrument = (position.instrumentId === null ? undefined : instruments.get(position.instrumentId)) ?? position.privateInstrument;
      const evaluated = valuePosition(position, instrument, quotes, now);
      if (position.source === 'debank') {
        // The amount is as current as the last sync; a market price adds its own age.
        const observation = position.observationId ? observationsById.get(position.observationId) : undefined;
        const amountStale = observation?.onchainBalance
          ? olderThan(observation.observedAt, now, 1)
          : Boolean(account.unverifiedZeroAt) || position.stale || debankObservationStale(observation, now);
        if (amountStale) evaluated.staleSyncedAmount = true;
        if (observation?.onchainBalance && evaluated.source === 'debank') evaluated.stale ||= olderThan(position.priceObservedAt, now, 1);
        evaluated.stale ||= amountStale;
      }
      const { instrumentIdentity: identity, investment, ...values } = evaluated;
      const symbol = (position.privateInstrument ?? instrument)?.symbol;
      const unitPriceUsd = values.valueUsd !== null && position.quantity !== null && new Decimal(position.quantity).gt(0)
        ? new Decimal(values.valueUsd).abs().div(position.quantity).toFixed() : null;
      accountItems.push({
        ...values, key: `position:${position.id}`, accountId: account.id, accountName: account.name, accountKind: account.kind,
        positionId: position.id, instrumentId: position.kind === 'defi' ? null : position.instrumentId, instrumentKey: position.kind === 'defi' ? null : identity, name: position.name, assetType: position.assetType,
        category: position.kind === 'bank_deposit' ? 'deposits' : position.assetType,
        assetClass: position.assetType === 'crypto' && isStablecoin(symbol, unitPriceUsd, pegUsd) ? 'cash' : typeClasses[position.assetType],
        kind: 'position', direction: position.direction,
        availability: isPositionLocked(position, now) ? 'locked' : 'available',
        chainId: position.chainId ?? position.privateInstrument?.chainId ?? instrument?.chainId ?? null,
        protocol: position.protocol, quantity: position.quantity, observedAt: position.observedAt,
        ...(values.source === 'debank' ? { precision: 'rounded' as const } : {}),
        includedInTotal: account.valuationMode === 'detailed',
        includedInAllocation: account.valuationMode === 'detailed' || (account.observationId !== null && position.observationId === account.observationId),
      });
    }
    const remainder = account.valuationMode === 'detailed' ? walletRemainder(data, account, adjustedTotal, now) : null;
    if (remainder) accountItems.push(remainder);
    const pendingSync = account.source === 'bitcoin' ? 'Bitcoin'
      : account.totalObservedAt === null && account.source === 'binance' ? 'Binance'
        : account.totalObservedAt === null && account.source === 'romanson' ? 'Romanson' : null;
    if (pendingSync && !accountItems.length) {
      accountItems.push({ ...cryptoRemainder(account), name: `Awaiting ${pendingSync} sync`, direction: 'asset', availability: 'unknown',
        valueUsd: null, observedAt: null, priceObservedAt: null, priceKind: 'missing', source: 'market', stale: true });
    }
    if (account.valuationMode === 'account_total' && (account.source === 'manual' || account.source === 'debank')) {
      const observation = data.observations.find(observation => observation.id === account.observationId);
      const assetClass = account.kind === 'evm' ? 'crypto' : 'other';
      const total: ValuedItem = {
        ...accountItem(account), key: `account:${account.id}`, name: account.name, assetType: assetClass, category: assetClass, assetClass,
        kind: 'account_total', direction: 'asset', availability: 'unknown', valueUsd: adjustedTotal, includedInTotal: true, includedInAllocation: false, observedAt: account.source === 'debank' ? observation?.observedAt ?? account.totalObservedAt : account.totalObservedAt, priceObservedAt: account.totalObservedAt,
        priceKind: account.source === 'manual' ? 'manual' : 'delayed', source: account.source,
        ...(observation?.precision ? { precision: observation.precision, roundingErrorUsd: observation.roundingErrorUsd } : {}),
        stale: account.stale || (account.source === 'debank' && account.totalObservedAt === null ? debankObservationStale(observation, now) : olderThan(account.totalObservedAt, now, account.source === 'manual' ? 7 : 1)),
      };
      items.push(total);
      if (total.valueUsd !== null) {
        const allocated = accountItems.filter(item => item.includedInAllocation && item.valueUsd !== null)
          .reduce((sum, item) => sum.plus(item.valueUsd!), new Decimal(0));
        const remainder = new Decimal(total.valueUsd).minus(allocated).toFixed();
        // The remainder belongs to the total's own asset class: everything an EVM total counts is crypto.
        if (!new Decimal(remainder).isZero()) accountItems.push({ ...total, key: `unallocated:${account.id}`, name: reconciles(total, remainder) ? 'Other tokens' : 'Not itemized', kind: 'unallocated', valueUsd: remainder, includedInTotal: false, includedInAllocation: true });
      } else {
        accountItems.push({ ...total, key: `unallocated:${account.id}`, name: 'Not itemized', kind: 'unallocated', includedInTotal: false, includedInAllocation: true });
      }
    }
    items.push(...accountItems);
  }
  const included = items.filter(item => item.includedInTotal);
  const valued = included.filter(item => item.valueUsd !== null);
  const assets = valued.filter(item => new Decimal(item.valueUsd!).gte(0)).reduce((sum, item) => sum.plus(item.valueUsd!), new Decimal(0));
  const liabilities = valued.filter(item => new Decimal(item.valueUsd!).lt(0)).reduce((sum, item) => sum.minus(item.valueUsd!), new Decimal(0));
  const observations = included.flatMap(item => [item.observedAt, item.priceObservedAt, item.fxObservedAt ?? null]).filter((value): value is string => value !== null).sort((a, b) => Date.parse(a) - Date.parse(b));
  return { ...aggregatePrecision(included), valueUsd: assets.minus(liabilities).toFixed(), assetsUsd: assets.toFixed(), liabilitiesUsd: liabilities.toFixed(),
    quality: valued.length !== included.length ? 'partial' : included.some(item => item.stale) ? 'mixed' : 'complete',
    valuedCount: valued.length, totalCount: included.length, compositionKey: compositionKey(items),
    latestObservedAt: observations.at(-1) ?? null, items };
}

/** Groups the allocation by a built-in key, or by a key function whose key also serves as the group's label. */
export function groupValuation(valuation: PortfolioValuation, by: 'category' | 'assetClass' | 'account' | 'instrument' | 'protocol' | 'availability' | ((item: ValuedItem) => string)) {
  const groups = new Map<string, ValuationGroup & { items: ValuedItem[] }>();
  const total = by === 'availability' ? valuation.assetsUsd : valuation.valueUsd;
  for (const item of valuation.items.filter(item => by === 'availability'
    ? item.includedInTotal && item.direction === 'asset' && (item.valueUsd === null || new Decimal(item.valueUsd).gte(0))
    : item.includedInAllocation)) {
    let key: string, label: string;
    if (typeof by === 'function') key = label = by(item);
    else if (by === 'availability') key = label = item.availability ?? 'unknown';
    else if (by === 'category') key = label = item.category;
    else if (by === 'assetClass') key = label = itemAssetClass(item);
    else if (by === 'account') { key = item.accountId; label = item.accountName; }
    else if (by === 'protocol') { key = `${item.accountId}:${item.chainId ?? ''}:${item.protocol ?? item.kind}`; label = item.protocol ?? (item.kind === 'unallocated' ? item.name : 'Wallet'); }
    else { key = item.protocol || item.kind === 'unallocated' ? item.key : item.instrumentKey ?? item.key; label = item.name; }
    const group = groups.get(key) ?? { key, label, valueUsd: '0', sharePercent: null, missingCount: 0, items: [] };
    group.items.push(item);
    if (item.valueUsd === null) group.missingCount++;
    else group.valueUsd = new Decimal(group.valueUsd).plus(item.valueUsd).toFixed();
    groups.set(key, group);
  }
  for (const group of groups.values()) {
    if (valuation.quality !== 'partial' && new Decimal(total).gt(0) && new Decimal(group.valueUsd).gte(0) && !group.missingCount)
      group.sharePercent = new Decimal(group.valueUsd).dividedBy(total).times(100).toFixed();
  }
  return [...groups.values()].map(({ items, ...group }) => ({ ...group, ...aggregatePrecision(items) }));
}
