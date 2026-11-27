import { Decimal as DecimalBase } from 'decimal.js';

export const Decimal = DecimalBase.clone({ precision: 80, toExpNeg: -100, toExpPos: 100 });

/** Number formats, named after their digit grouping and decimal mark: 1,234.56 · 1 234,56 · 1.234,56 · 1’234.56. */
export const NUMBER_FORMATS = ['comma_dot', 'space_comma', 'dot_comma', 'apostrophe_dot'] as const;
/** Whether amounts carry the currency's sign or its ISO code, and on which side of the number. */
export const CURRENCY_FORMATS = ['symbol_before', 'symbol_after', 'code_before', 'code_after'] as const;
export type NumberFormat = typeof NUMBER_FORMATS[number];
export type CurrencyFormat = typeof CURRENCY_FORMATS[number];
export interface NumberStyle { numberFormat: NumberFormat; currencyFormat: CurrencyFormat }
/** The style of an instance that has not chosen one: $1,234.56. */
export const DEFAULT_NUMBER_STYLE: NumberStyle = { numberFormat: 'comma_dot', currencyFormat: 'symbol_before' };

// The space separators do not break, so a figure never wraps across lines.
const marks: Record<NumberFormat, [group: string, decimal: string]> = { comma_dot: [',', '.'], space_comma: [' ', ','], dot_comma: ['.', ','], apostrophe_dot: ['’', '.'] };

/** A plain decimal string, such as "-1234.5" or Intl's compact "646.8K", with the style's digit grouping and decimal mark. */
export function formatDigits(value: string, style: NumberStyle): string {
  const [group, decimal] = marks[style.numberFormat];
  const [whole, fraction] = value.split('.');
  return whole.replace(/\B(?=(\d{3})+(?!\d))/g, group) + (fraction ? decimal + fraction : '');
}

const symbols = new Map<string, string>();
/** A currency's English sign, which keeps currencies apart ($ for USD, CA$ for CAD), or its code when it has none (CHF). */
function currencySymbol(currency: string) {
  let symbol = symbols.get(currency);
  if (symbol === undefined) {
    symbol = new Intl.NumberFormat('en-US', { style: 'currency', currency }).formatToParts(0).find(part => part.type === 'currency')!.value;
    symbols.set(currency, symbol);
  }
  return symbol;
}

/** A formatted amount with the currency's sign or code where the style puts it; a minus sign stays first: -$1,234, -1,234 USD. */
export function withCurrency(amount: string, currency: string, style: NumberStyle): string {
  const [display, side] = style.currencyFormat.split('_');
  const label = display === 'symbol' ? currencySymbol(currency) : currency;
  if (side === 'after') return `${amount} ${label}`;
  const sign = amount.startsWith('-') ? '-' : '';
  return `${sign}${label}${/\p{L}$/u.test(label) ? ' ' : ''}${amount.slice(sign.length)}`;
}

export function formatMoney(value: string | null, currency: string, decimals: 0 | 1 | 2, style: NumberStyle): string {
  if (value === null) return 'Not valued';
  return withCurrency(formatDigits(new Decimal(value).toFixed(decimals), style), currency, style);
}

export function formatQuantity(value: string | null, style: NumberStyle): string {
  if (value === null) return '—';
  return formatDigits(new Decimal(value).toFixed(), style);
}

/** A money value to the cent, the most the app shows or hands out for money, whatever the asset: 11263.53. */
export function centsDecimal(value: string): string {
  return new Decimal(value).toFixed(2);
}

/**
 * The most digits the app shows or hands out for an amount that is not money, such as a quantity, a price or a rate:
 * eight decimals, enough for bitcoin, or eight significant digits below 1, so a computed value never carries
 * Decimal's long tail: 30238.21219573, 0.000012345679.
 */
export function detailDecimal(value: string): string {
  const amount = new Decimal(value);
  return amount.toDecimalPlaces(Math.max(8, 7 - amount.e)).toFixed();
}
