import { Decimal as DecimalBase } from 'decimal.js';

export const Decimal = DecimalBase.clone({ precision: 80, toExpNeg: -100, toExpPos: 100 });

function groupThousands(amount: string) {
  const [whole, fraction] = amount.split('.');
  return whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',') + (fraction ? `.${fraction}` : '');
}

function withCurrency(amount: string, currency: string) {
  return currency === 'USD' ? `${amount.startsWith('-') ? '-' : ''}$${amount.replace(/^-/, '')}` : `${amount} ${currency}`;
}

export function formatMoney(value: string | null, currency = 'USD', decimals: 0 | 1 | 2 = 2): string {
  if (value === null) return 'Not valued';
  return withCurrency(groupThousands(new Decimal(value).toFixed(decimals)), currency);
}

/**
 * Groups thousands. Without `significant` the value is shown exactly. With it, the value is rounded for display to that
 * many significant digits, keeping at least `decimals` places once it reaches 1, and trailing zeros are dropped:
 * 193.798449612403 → 193.798, 42350.18 → 42,350.18, 0.000123456789 → 0.000123457.
 */
export function formatQuantity(value: string | null, significant?: number, decimals = 2): string {
  if (value === null) return '—';
  let number = new Decimal(value);
  if (significant !== undefined) {
    const integerDigits = number.abs().gte(1) ? number.abs().trunc().toFixed().length : 0;
    number = integerDigits ? number.toDecimalPlaces(Math.max(decimals, significant - integerDigits)) : number.toSignificantDigits(significant);
  }
  return groupThousands(number.toFixed());
}

/** A unit price: two decimals from 1 upward, four significant digits below 1 so small prices stay readable. */
export function formatPrice(value: string | null, currency = 'USD'): string {
  if (value === null) return 'Not available';
  const number = new Decimal(value);
  return number.abs().gte(1) || number.isZero() ? formatMoney(value, currency) : withCurrency(formatQuantity(value, 4), currency);
}
