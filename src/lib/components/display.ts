import { aggregatePrecision, Decimal, formatMoney } from '#lib/domain/index.ts';
import type { AssetType, PortfolioSettings, ValuedItem, ValuationGroup } from '#lib/domain/types.ts';

export const assetLabels = { crypto: 'Crypto', equity: 'Stocks', cash: 'Cash', private: 'Private investments', other: 'Other', deposits: 'Deposits', unallocated: 'Unallocated' };
export const availabilityLabels = { available: 'Available', locked: 'Locked', unknown: 'Unknown availability' };
export const modeLabels = { market: 'Market price', fx: 'Shared FX rate', manual_price: 'Manual unit price', manual_total: 'Manual total value' };
export const accountLabels = { bank: 'Bank', broker: 'Broker', exchange: 'Exchange', evm: 'EVM wallet', other: 'Other' };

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

export function dateTime(value: string | null | undefined, settings: Partial<PortfolioSettings> = {}) {
  return value ? new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeStyle: 'short', timeZone: settings.timezone ?? 'UTC', hourCycle: settings.timeFormat === '12h' ? 'h12' : 'h23' }).format(new Date(value)) : 'Not available';
}

/** Calendar date without a time, e.g. "Apr 22, 2027". Unlock dates are entered as days and stored at 00:00 UTC. */
export function calendarDate(value: string | null | undefined) {
  return value ? new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeZone: 'UTC' }).format(new Date(value)) : 'Not available';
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

/** Money with an explicit sign for changes: +$1.00, -$1.00, $0.00. */
export function signedMoney(value: string, evidence?: Pick<ValuedItem, 'precision' | 'roundingErrorUsd'>) {
  const formatted = estimateMoney(value, evidence);
  return new Decimal(value).gt(0) ? `+${formatted}` : formatted;
}

/** Short currency amount for compact labels such as chart centres: $646.8K. */
export function compactMoney(value: string | null) {
  if (value === null) return '—';
  return new Intl.NumberFormat('en-US', { notation: 'compact', style: 'currency', currency: 'USD', maximumFractionDigits: 1 }).format(Number(value));
}

export function englishValidation(event: Event) {
  const field = event.target;
  if (field instanceof HTMLInputElement || field instanceof HTMLSelectElement || field instanceof HTMLTextAreaElement) {
    field.setCustomValidity(event.type !== 'invalid' ? '' : field.validity.valueMissing ? 'This field is required.' : field.validity.patternMismatch ? 'Enter a value in the required format.' : 'Enter a valid value.');
  }
}
