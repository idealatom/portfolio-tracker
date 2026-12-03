import { aggregatePrecision, Decimal, isPositionLocked, isSynced, isYahooListing, quoteIndex, SYNC_SOURCES } from '#lib/domain/index.ts';
import * as numbers from '#lib/domain/decimal.ts';
import type { Account, AssetType, Instrument, PortfolioSettings, Position, Quote, ValuedItem, ValuationGroup } from '#lib/domain/types.ts';
import { evmHistoryNetwork, isBitcoinHistoryInstrument, type HoldingHistoryPoint } from '#lib/domain/holding-history.ts';
import type { DecimalString } from '#lib/domain/types.ts';
import { numberStyle } from '#lib/client/number-style.svelte.ts';

/** Money in the instance's number and currency format: $1,234.56 by default. */
export function formatMoney(value: string | null, currency = 'USD', decimals: 0 | 1 | 2 = 2) {
  return numbers.formatMoney(value, currency, decimals, numberStyle);
}

/** An exact amount in the instance's number format. */
export function formatQuantity(value: string | null) {
  return numbers.formatQuantity(value, numberStyle);
}

/** An amount for a hover detail, cut by the app's one rule for exact amounts (`detailDecimal`): 30,238.21219573. */
export function detailQuantity(value: string) {
  return formatQuantity(numbers.detailDecimal(value));
}

/** A decimal string already rounded for display, such as a percentage, in the instance's number format; trailing zeros stay. */
export function formatDigits(value: string) {
  return numbers.formatDigits(value, numberStyle);
}

/** A formatted amount with the currency's sign or code where the instance puts it. */
function withCurrency(amount: string, currency: string) {
  return numbers.withCurrency(amount, currency, numberStyle);
}

export const assetLabels = { crypto: 'Crypto', equity: 'Stocks', cash: 'Cash', private: 'Private investments', other: 'Other', deposits: 'Deposits', unallocated: 'Unallocated' };
export const classLabels = { cash: 'Cash & equivalents', equity: 'Stocks', crypto: 'Crypto', private: 'Private investments', other: 'Other' };
export const availabilityLabels = { available: 'Available', locked: 'Locked', unknown: 'Unknown availability' };
export const modeLabels = { market: 'Market price', fx: 'Shared FX rate', manual_price: 'Manual unit price', manual_total: 'Manual total value' };
export const accountLabels = { bank: 'Bank', broker: 'Broker', exchange: 'Exchange', evm: 'EVM wallet', bitcoin: 'Bitcoin wallet', a2dao: 'A2DAO / OwnIt', other: 'Other' };

/** Shown when an icon has no image: short text on a colored chip. */
export interface IconFallback { text: string; color: string }

// Dark enough for white text (contrast above 5:1 for each).
const walletColors = ['#34628f', '#744a96', '#986039', '#28756c', '#a0475b', '#586c35', '#535ba1', '#8c526d', '#306e87', '#806222', '#775348', '#416f4c'];

/**
 * A wallet's icon when it has no website icon, or that icon fails to load: the two characters after 0x,
 * on a color hashed from the whole address so wallets with the same first characters usually still differ.
 */
export function walletIcon(address: string | null | undefined): IconFallback | null {
  if (!address || !/^0x[\da-f]{40}$/i.test(address)) return null;
  let hash = 2166136261;
  for (const character of address.toLowerCase()) hash = Math.imul(hash ^ character.charCodeAt(0), 16777619);
  return { text: address.slice(2, 4).toUpperCase(), color: walletColors[(hash >>> 0) % walletColors.length] };
}
/** Line icons for asset types and categories, drawn in a 24×24 view box. */
export const assetTypeIcons: Record<string, string> = {
  cash: 'M2.5 7h19v10h-19zM12 9.5a2.5 2.5 0 1 0 0 5a2.5 2.5 0 1 0 0-5M6 12h.01M18 12h.01',
  deposits: 'M3 10l9-6 9 6M5 10v8M9.5 10v8M14.5 10v8M19 10v8M3 20h18',
  equity: 'M3 17l5-5 4 4 9-9M15 7h6v6',
  crypto: 'M12 3a9 9 0 1 0 0 18a9 9 0 1 0 0-18M9.5 8h3.5a2 2 0 0 1 0 4H9.5zM9.5 12h4a2 2 0 0 1 0 4h-4zM9.5 8v8M11 6.5V8M11 16v1.5',
  private: 'M4 20V9l8-5 8 5v11M9 20v-5h6v5M3 20h18',
  defi: 'M12 3l9 5-9 5-9-5zM3 12.5l9 5 9-5M3 16.5l9 5 9-5',
  other: 'M5 12h.01M12 12h.01M19 12h.01'
};

export type Availability = keyof typeof availabilityLabels;

/**
 * Availability as the overview counts it: a recorded lock wins; otherwise a holding inside an account
 * valued by its wallet total has unknown availability, because that total carries no lock details.
 */
export function positionAvailability(position: Position, account: Pick<Account, 'valuationMode'> | undefined, now = new Date().toISOString()): Availability {
  if (isPositionLocked(position, now)) return 'locked';
  return account?.valuationMode === 'account_total' ? 'unknown' : 'available';
}

/** Amount for lists: up to 4 decimals (2 from 1,000), or 4 significant digits below 1. */
export function shortQuantity(value: string | null) {
  if (value === null) return '—';
  const amount = new Decimal(value);
  const size = amount.abs();
  const rounded = size.isZero() ? amount : size.gte(1000) ? amount.toDecimalPlaces(2) : size.gte(1) ? amount.toDecimalPlaces(4) : amount.toSignificantDigits(4);
  return formatQuantity(rounded.toFixed());
}

/** Unit price for lists: cents from 1, otherwise 4 significant digits (at least 2 decimals). */
export function shortPrice(value: string | null, currency = 'USD') {
  if (value === null) return '—';
  const price = new Decimal(value);
  if (price.abs().gte(1) || price.isZero()) return formatMoney(price.toFixed(), currency);
  const significant = price.toSignificantDigits(4);
  return withCurrency(formatDigits(significant.decimalPlaces() < 2 ? significant.toFixed(2) : significant.toFixed()), currency);
}

/** A run of a figure's new text; `old` marks a digit that changed and holds the character it replaces ('' when there was none). */
export interface RollingPart { text: string; old?: string }

/** The new text of a figure in runs, aligned at the right with the old text so that units line up with units. */
export function rollingParts(before: string, after: string): RollingPart[] {
  const parts: RollingPart[] = [];
  const shift = before.length - after.length;
  for (let index = 0; index < after.length; index++) {
    const char = after[index];
    const old = before[index + shift] ?? '';
    const last = parts.at(-1);
    if (char !== old && /\d/.test(char)) parts.push({ text: char, old });
    else if (last && last.old === undefined) last.text += char;
    else parts.push({ text: char });
  }
  return parts;
}

/**
 * How a position moved over a period. `price` compares the USD price of one unit, so deposits and withdrawals do not
 * count; `value` compares the whole holding and is used only when the position has no amount (a manual total, a DeFi net position).
 */
export interface ValueChange { kind: 'price' | 'value'; from: string; to: string; percent: string | null; since: string }
interface PositionTrend { points: { at: string; value: number }[]; change: ValueChange | null }
/** Periods offered for the change column, in days. */
export const trendPeriods = { '1D': 1, '7D': 7, '30D': 30 } as const;
export type TrendPeriod = keyof typeof trendPeriods;
/** Days of history each period needs: its own length plus room for a missed daily snapshot. */
export const trendHistoryDays: Record<TrendPeriod, number> = { '1D': 3, '7D': 9, '30D': 32 };
const TREND_PERIOD_KEY = 'portfolio-change-period';

/** The change period this browser chose last, so its history can load before the table appears. */
export function savedTrendPeriod(): TrendPeriod {
  try {
    const saved = localStorage.getItem(TREND_PERIOD_KEY);
    if (saved && saved in trendPeriods) return saved as TrendPeriod;
  } catch {}
  return '7D';
}

export function saveTrendPeriod(period: TrendPeriod) {
  try { localStorage.setItem(TREND_PERIOD_KEY, period); } catch {}
}

/** The fields of a saved item that price a holding; the change column's history carries only these. */
type TrendItem = Pick<ValuedItem, 'positionId' | 'name' | 'assetType' | 'currency'>
  & Partial<Pick<ValuedItem, 'instrumentKey' | 'chainId' | 'valueUsd' | 'quantity' | 'unitPrice' | 'quoteUnitFactor' | 'fxRate'>>;
/** A daily detailed snapshot as the change column reads it. */
type TrendSnapshot = { timestamp: string; detailed?: boolean; items: TrendItem[] };
/** Everything the change column needs: daily snapshots and market prices since the period start. */
export type PositionHistory = { snapshots: TrendSnapshot[]; prices: PriceHistory };

const DAY = 86_400_000;

/** USD price of one unit: the quote when there is one, otherwise value ÷ amount; null without a positive amount. */
export function unitPriceUsd(item: Pick<TrendItem, 'unitPrice' | 'quoteUnitFactor' | 'fxRate' | 'valueUsd' | 'quantity'>) {
  if (item.unitPrice != null && item.fxRate != null) return new Decimal(item.unitPrice).times(item.quoteUnitFactor ?? '1').times(item.fxRate);
  if (item.valueUsd != null && item.quantity != null && new Decimal(item.quantity).gt(0)) return new Decimal(item.valueUsd).abs().div(item.quantity);
  return null;
}

/**
 * Keys of the asset whose price an item carries, shared by every position holding it: a cash currency, or a known instrument
 * and the token name on its network. A source sync that recreates a position, or a second wallet with the same token, keeps the history.
 */
function assetKeys(item: TrendItem) {
  if (item.assetType === 'cash') return [`cash:${item.currency}`];
  return [...(item.instrumentKey ? [`instrument:${item.instrumentKey}`] : []), `token:${item.chainId ?? ''}:${item.name.trim().toLowerCase()}`];
}

/** Market price points per instrument as the server sends them, oldest first: [unix seconds, price]. */
type PriceHistory = Record<string, [number, DecimalString][]>;
export type PricePoint = { at: string; time: number; value: InstanceType<typeof Decimal> };
const SPARKLINE_POINTS = 120;

/**
 * Market price history of each position priced from a quote, in USD. A price quoted in another currency is converted
 * at today's exchange rate, so the change shows the asset's own price move rather than the currency's.
 */
export function positionPriceSeries(positions: Position[], instruments: Instrument[], history: PriceHistory | null, quotes: Quote[] = []): Map<string, PricePoint[]> {
  const series = new Map<string, PricePoint[]>();
  if (!history) return series;
  const rates = quoteIndex(quotes);
  for (const position of positions) {
    const instrument = position.valuationMode === 'market' && position.instrumentId ? instruments.find(item => item.id === position.instrumentId) : undefined;
    const points = instrument ? history[instrument.id] : undefined;
    if (!instrument || !points?.length) continue;
    const rate = instrument.currency === 'USD' ? '1' : rates.fx(instrument.currency)?.price;
    if (!rate) continue;
    const unit = new Decimal(instrument.quoteUnitFactor).times(rate);
    series.set(position.id, points.map(([seconds, price]) => ({ at: new Date(seconds * 1000).toISOString(), time: seconds * 1000, value: new Decimal(price).times(unit) })));
  }
  return series;
}

/**
 * Price the on-chain balance strictly between two verified records on a native chain. Manual observations and token
 * transfer blocks do not establish a continuous balance. A conflicting tracker observation breaks that interval too.
 */
export function pricedChainIntervals(holdings: HoldingHistoryPoint[], history: PositionHistory, position: Position, instrument?: Instrument) {
  if (!instrument || instrument.currency !== 'USD' || position.direction !== 'asset' || Number(position.feePercent) || Number(position.profitFeePercent)) return [];
  const btc = isBitcoinHistoryInstrument(instrument) && position.source === 'bitcoin';
  if (!btc && !(instrument.native && evmHistoryNetwork(instrument.chainId))) return [];
  const source = btc ? 'bitcoin' : 'blockscout';
  const prices = history.prices[instrument.id];
  if (!prices?.length) return [];
  const observed = history.snapshots.flatMap(snapshot => {
    const item = snapshot.items.find(row => row.positionId === position.id);
    return item ? [{ at: Date.parse(snapshot.timestamp), quantity: item.quantity }] : [];
  }).sort((a, b) => a.at - b.at);
  const samples: { at: string; quantity: string; valueUsd: string; unitPriceUsd: string }[] = [];
  let priceIndex = 0, observationIndex = 0;
  const factor = new Decimal(instrument.quoteUnitFactor);
  for (let i = 1; i < holdings.length; i++) {
    const from = holdings[i - 1], to = holdings[i];
    if (from.source !== source || to.source !== source) continue;
    const start = Date.parse(from.at), end = Date.parse(to.at), amount = new Decimal(from.quantity);
    while (observationIndex < observed.length && observed[observationIndex].at < start) observationIndex++;
    let agrees = true;
    while (observationIndex < observed.length && observed[observationIndex].at < end) {
      const quantity = observed[observationIndex++].quantity;
      if (quantity == null || !amount.eq(quantity)) agrees = false;
    }
    while (priceIndex < prices.length && prices[priceIndex][0] * 1000 <= start) priceIndex++;
    while (priceIndex < prices.length && prices[priceIndex][0] * 1000 < end) {
      const [seconds, raw] = prices[priceIndex++];
      if (!agrees) continue;
      const price = new Decimal(raw).times(factor);
      samples.push({ at: new Date(seconds * 1000).toISOString(), quantity: from.quantity, unitPriceUsd: price.toFixed(), valueUsd: amount.times(price).toFixed() });
    }
  }
  return samples;
}

/** Evenly thins a line to at most `limit` points, keeping both ends. */
function thin<T>(points: T[], limit: number): T[] {
  if (points.length <= limit) return points;
  const step = (points.length - 1) / (limit - 1);
  return Array.from({ length: limit }, (_, index) => points[Math.round(index * step)]);
}

/**
 * Movement of each current position over a period and the live valuation. A position priced by the market compares
 * against its market price history when that reaches back to the period start; otherwise against saved detailed
 * snapshots (taken daily). The change compares against the point closest to the period start that is at least half
 * the period old.
 */
export function positionTrends(snapshots: TrendSnapshot[], items: ValuedItem[], days: number, now = Date.now(), prices?: Map<string, PricePoint[]>): Map<string, PositionTrend> {
  const period = days * DAY;
  const history = snapshots.filter(snapshot => snapshot.detailed !== false && Date.parse(snapshot.timestamp) < now)
    .sort((a, b) => a.timestamp.localeCompare(b.timestamp))
    .map(snapshot => {
      const positions = new Map<string, TrendItem>();
      // One price per asset: the largest holding's, where a source's whole-dollar rounding distorts the price least.
      const prices = new Map<string, { price: InstanceType<typeof Decimal>; weight: InstanceType<typeof Decimal> }>();
      for (const saved of snapshot.items) {
        if (saved.positionId) positions.set(saved.positionId, saved);
        const price = unitPriceUsd(saved);
        const weight = new Decimal(saved.valueUsd ?? 0).abs();
        if (price) for (const key of assetKeys(saved)) if (!prices.get(key)?.weight.gte(weight)) prices.set(key, { price, weight });
      }
      return { at: snapshot.timestamp, time: Date.parse(snapshot.timestamp), positions, prices };
    });
  const trends = new Map<string, PositionTrend>();
  for (const item of items) {
    if (!item.positionId || item.valueUsd === null) continue;
    const price = unitPriceUsd(item);
    const keys = assetKeys(item);
    const current = price ?? new Decimal(item.valueUsd);
    const market = price ? prices?.get(item.positionId)?.filter(point => point.time < now) : undefined;
    const fromMarket = market?.some(point => point.time <= now - period / 2 && point.time >= now - period * 2);
    // A quoted or synced price is the asset's, shared by every position holding it; a hand-entered price is this position's own.
    const past = fromMarket ? market! : history.flatMap(point => {
      const saved = point.positions.get(item.positionId!);
      const own = saved && unitPriceUsd(saved);
      const shared = keys.map(key => point.prices.get(key)?.price).find(Boolean);
      const value = price
        ? item.source === 'manual' ? own ?? shared : shared ?? own
        : saved?.valueUsd != null ? new Decimal(saved.valueUsd) : null;
      return value ? [{ at: point.at, time: point.time, value }] : [];
    });
    const target = now - period;
    const candidates = past.filter(point => point.time <= now - period / 2 && point.time >= now - period * 2);
    const base = candidates.length ? candidates.reduce((best, point) => Math.abs(point.time - target) < Math.abs(best.time - target) ? point : best) : null;
    const change: ValueChange | null = base ? {
      kind: price ? 'price' : 'value', from: base.value.toFixed(), to: current.toFixed(), since: base.at,
      percent: base.value.isZero() ? null : current.minus(base.value).div(base.value.abs()).times(100).toFixed()
    } : null;
    // The sparkline starts at the comparison point, so its shape and the figure next to it agree.
    const from = Math.min(base?.time ?? Infinity, now - period - DAY / 2);
    const recent = thin(past.filter(point => point.time >= from), SPARKLINE_POINTS).map(point => ({ at: point.at, value: point.value.toNumber() }));
    trends.set(item.positionId, { points: recent.length ? [...recent, { at: new Date(now).toISOString(), value: current.toNumber() }] : [], change });
  }
  return trends;
}

export function assetCategory(type: AssetType | 'deposits' | 'unallocated') {
  return type === 'fund' ? 'equity' : type;
}

export function combineStockGroups(groups: ValuationGroup[]) {
  const stocks = groups.filter(group => group.key === 'equity' || group.key === 'fund');
  if (!stocks.length) return groups;
  const merged = { ...stocks[0], key: 'equity', label: assetLabels.equity,
    valueUsd: stocks.reduce((sum, group) => sum.plus(group.valueUsd), new Decimal(0)).toFixed(),
    sharePercent: stocks.some(group => group.sharePercent === null) ? null : stocks.reduce((sum, group) => sum.plus(group.sharePercent!), new Decimal(0)).toFixed(),
    missingCount: stocks.reduce((sum, group) => sum + group.missingCount, 0),
    ...(stocks.length > 1 ? aggregatePrecision(stocks) : {})
  };
  return groups.flatMap(group => group === stocks[0] ? [merged] : stocks.includes(group) ? [] : [group]);
}

/** Display name; a DeFi net position without a token breakdown is named after its protocol. */
export function positionName(position: Pick<Position, 'name' | 'kind' | 'protocol'>, instrument?: Pick<Instrument, 'name'>) {
  return position.kind === 'defi' && position.protocol && (position.name === 'DeFi position' || position.name === position.protocol) ? instrument?.name ?? position.protocol : position.name;
}

/** Intl formatters are slow to build and tables format a value per cell, so each format is built once. */
const dateFormats = new Map<string, Intl.DateTimeFormat>();
function dateFormat(options: Intl.DateTimeFormatOptions) {
  const key = JSON.stringify(options);
  let format = dateFormats.get(key);
  if (!format) dateFormats.set(key, format = new Intl.DateTimeFormat('en-US', options));
  return format;
}
const relativeFormat = new Intl.RelativeTimeFormat('en', { numeric: 'auto' });
const compactNumber = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 });

/** Relative time such as "23 days ago" or "last month". */
export function relativeTime(value: string, now = Date.now()) {
  const seconds = (Date.parse(value) - now) / 1000;
  const magnitude = Math.abs(seconds);
  if (magnitude < 60) return 'just now';
  const [size, unit] = magnitude < 3600 ? [60, 'minute'] as const : magnitude < 86400 ? [3600, 'hour'] as const : magnitude < 2592000 ? [86400, 'day'] as const : magnitude < 31536000 ? [2592000, 'month'] as const : [31536000, 'year'] as const;
  return relativeFormat.format(Math.trunc(seconds / size), unit);
}

/** Whether an included item should appear in "Worth a quick check": valuation marks a hand-entered value stale once it is due for confirmation. */
export function needsAttention(item: ValuedItem) {
  return item.includedInTotal && (item.valueUsd === null || item.stale);
}

/** Which input needs attention and where it can be updated. */
export function staleSubject(item: ValuedItem, position?: Pick<Position, 'stale' | 'source'>): 'amount' | 'fx' | 'price' | 'value' {
  if (item.staleSyncedAmount || item.source === 'debank') return 'amount';
  if (item.staleFxOnly) return 'fx';
  return item.source === 'manual' || position?.source === 'manual' && position.stale ? 'value' : 'price';
}

export function attentionReason(item: ValuedItem, position?: Pick<Position, 'stale' | 'source'>, now = Date.now()) {
  const ago = (value: string | null | undefined) => value ? relativeTime(value, now) : 'a while ago';
  if (item.valueUsd === null) {
    if (item.kind === 'unallocated') return 'Awaiting a balance from the account sync';
    if (item.priceKind === 'missing') return 'Missing market price';
    if (item.fxRate === null && item.currency !== 'USD') return `Missing ${item.currency} exchange rate`;
    return 'Missing valuation';
  }
  if (!item.stale) return `Balance confirmed ${ago(item.observedAt)}`;
  const subject = staleSubject(item, position);
  if (subject === 'amount') {
    if (position?.source === 'debank' && position.stale) return 'Not in the latest DeBank sync';
    const provider = position && isSynced(position) ? SYNC_SOURCES[position.source].provider : 'DeBank';
    return `Last ${provider} sync ${ago(item.observedAt)}`;
  }
  if (subject === 'fx') return `Last exchange rate ${ago(item.fxObservedAt)}`;
  if (subject === 'value') return `Value confirmed ${ago(item.priceObservedAt ?? item.observedAt)}`;
  return `Last price ${ago(item.priceObservedAt)}`;
}

/** The operation that can update this item. A synced account owns its balances; a quote refresh owns prices and FX. */
export function reviewAction(item: ValuedItem, position: Position | undefined, account: Account, instrument?: Instrument): 'sync' | 'quotes' | 'confirm' | 'edit' {
  const subject = staleSubject(item, position);
  if (isSynced(account) && (!position || subject === 'amount')) return 'sync';
  if (position) {
    const missing = item.valueUsd === null;
    if (subject === 'fx' || missing && item.currency !== 'USD' && item.fxRate === null) return 'quotes';
    const pricedByProvider = instrument && (isYahooListing(instrument) || instrument.provider === 'defillama' || instrument.provider === 'binance');
    if (position.source === 'manual' && position.stale && !missing) return 'confirm';
    if (position.valuationMode === 'market' && pricedByProvider && position.quantity !== null && new Decimal(position.quantity).gt(0)) return 'quotes';
    if (isSynced(account)) return 'sync';
  }
  return item.valueUsd !== null && subject === 'value' ? 'confirm' : 'edit';
}

/** Short status for a stale value in asset lists. */
export function staleLabel(item: ValuedItem, position?: Pick<Position, 'stale' | 'source'>) {
  const subject = staleSubject(item, position);
  if (subject === 'fx') return 'Exchange rate outdated';
  if (subject === 'amount') return position?.stale && position.source === 'debank' ? 'Not in latest sync' : 'Sync outdated';
  return subject === 'value' ? 'Needs confirmation' : 'Price outdated';
}

/** Midnight on 1 January of the current year in a time zone, as epoch milliseconds. */
export function startOfYear(timeZone: string, now = Date.now()) {
  const parts = (instant: number) => Object.fromEntries(dateFormat({ timeZone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' })
    .formatToParts(instant).filter(part => part.type !== 'literal').map(part => [part.type, Number(part.value)]));
  const guess = Date.UTC(parts(now).year, 0, 1);
  const local = parts(guess);
  const offset = Date.UTC(local.year, local.month - 1, local.day, local.hour, local.minute, local.second) - guess;
  return guess - offset;
}

export function dateTime(value: string | null | undefined, settings: Partial<PortfolioSettings> = {}) {
  return value ? dateFormat({ dateStyle: 'medium', timeStyle: 'short', timeZone: settings.timezone ?? 'UTC', hourCycle: settings.timeFormat === '12h' ? 'h12' : 'h23' }).format(new Date(value)) : 'Not available';
}

/** Calendar date without a time, e.g. "Apr 22, 2027". Unlock dates are entered as days and stored at 00:00 UTC. */
export function calendarDate(value: string | null | undefined) {
  return value ? dateFormat({ dateStyle: 'medium', timeZone: 'UTC' }).format(new Date(value)) : 'Not available';
}

/** The viewer's local calendar day (YYYY-MM-DD) of an instant; today when omitted. */
export function localDay(value?: string | null) {
  const date = value ? new Date(value) : new Date();
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

/** Instant for a "checked on" day: the original instant if the day is unchanged, now for today, otherwise local noon. */
export function checkedAt(day: string, original?: string | null) {
  if (original && localDay(original) === day) return original;
  if (day === localDay()) return new Date().toISOString();
  return new Date(`${day}T12:00:00`).toISOString();
}

export function qualityLabel(quality: string) {
  return quality === 'complete' ? 'Complete valuation' : quality === 'mixed' ? 'Includes stale values' : 'Partially valued';
}

export function estimateMoney(value: string | null, evidence?: Pick<ValuedItem, 'precision' | 'roundingErrorUsd'>) {
  if (value === null || !evidence?.precision || evidence.precision === 'exact') return formatMoney(value);
  const uncertainty = Number(evidence.roundingErrorUsd);
  const decimals = evidence.roundingErrorUsd == null ? 0 : uncertainty >= 0.5 ? 0 : uncertainty >= 0.05 ? 1 : 2;
  return `${evidence.precision === 'less_than' ? 'Less than ' : ''}${formatMoney(value, 'USD', decimals)}`;
}

/** Money in a column read top to bottom: whole dollars, with cents only below $10 where they still matter. */
export function listMoney(value: string | null, evidence?: Pick<ValuedItem, 'precision' | 'roundingErrorUsd'>) {
  if (value === null || new Decimal(value).abs().lt(10)) return estimateMoney(value, evidence);
  return `${evidence?.precision === 'less_than' ? 'Less than ' : ''}${formatMoney(value, 'USD', 0)}`;
}

/** Money with an explicit sign for changes: +$1.00, -$1.00, $0.00. */
export function signedMoney(value: string, evidence?: Pick<ValuedItem, 'precision' | 'roundingErrorUsd'>) {
  const formatted = estimateMoney(value, evidence);
  return new Decimal(value).gt(0) ? `+${formatted}` : formatted;
}

/** Overview amounts retain the sign and distinguish a small balance from zero. */
export function overviewMoney(value: string | null, evidence?: Pick<ValuedItem, 'precision' | 'roundingErrorUsd'>, signed = false) {
  if (value === null) return estimateMoney(value);
  const amount = new Decimal(value);
  const sign = amount.lt(0) ? '-' : signed && amount.gt(0) ? '+' : '';
  if (!amount.isZero() && amount.abs().lt(1)) return `${sign}<${formatMoney('1', 'USD', 0)}`;
  const rounded = formatMoney(amount.abs().toFixed(), 'USD', 0);
  return evidence?.precision === 'less_than' ? `${sign}<${rounded}` : `${sign}${rounded}`;
}

/** Short currency amount for compact labels such as chart centres: $646.8K. */
export function compactMoney(value: string | null) {
  if (value === null) return '—';
  return withCurrency(formatDigits(compactNumber.format(Number(value))), 'USD');
}

export function englishValidation(event: Event) {
  const field = event.target;
  // DecimalInput owns numeric validity and its inline error message.
  if (field instanceof HTMLInputElement && field.inputMode === 'decimal') return;
  if (field instanceof HTMLInputElement || field instanceof HTMLSelectElement || field instanceof HTMLTextAreaElement) {
    field.setCustomValidity(event.type !== 'invalid' ? '' : field.validity.valueMissing ? 'This field is required.' : field.validity.patternMismatch ? 'Enter a value in the required format.' : 'Enter a valid value.');
  }
}

/**
 * Filters select options by a typed query and ranks the matches: the label starts with the query
 * (e.g. a currency code), then a word starts with it, then it appears inside a word. Ties keep the given order.
 */
export function matchOptions<T extends { label: string }>(options: T[], query: string): T[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return options;
  const rank = (label: string) => {
    const text = label.toLowerCase();
    let at = text.indexOf(needle);
    if (at < 0) return -1;
    if (at === 0) return 0;
    for (; at >= 0; at = text.indexOf(needle, at + 1)) if (!/[\p{L}\p{N}]/u.test(text[at - 1])) return 1;
    return 2;
  };
  return options.map(option => ({ option, rank: rank(option.label) })).filter(item => item.rank >= 0).sort((a, b) => a.rank - b.rank).map(item => item.option);
}

/** Orders known values either way and keeps unknown ones (null or undefined) last in both directions. */
export function compareKnown<T>(a: T | null | undefined, b: T | null | undefined, compare: (left: T, right: T) => number, descending: boolean) {
  return a == null ? b == null ? 0 : 1 : b == null ? -1 : compare(a, b) * (descending ? -1 : 1);
}

/** Orders decimal amounts such as USD values, with unvalued ones last. */
export const compareAmounts = (a: string | null | undefined, b: string | null | undefined, descending: boolean) =>
  compareKnown(a, b, (left, right) => new Decimal(left).cmp(right), descending);

/** Orders names A to Z, ignoring case and reading digits as numbers ("Wallet 2" before "Wallet 10"). */
export const compareNames = (a: string, b: string) => a.localeCompare(b, 'en', { sensitivity: 'base', numeric: true });

/** A timestamp in milliseconds, or null when it is missing or not a valid date. */
export function knownTime(value: string | null | undefined) {
  const time = value ? Date.parse(value) : NaN;
  return Number.isFinite(time) ? time : null;
}
