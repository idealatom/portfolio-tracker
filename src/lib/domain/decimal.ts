import { Decimal as DecimalBase } from 'decimal.js';

export const Decimal = DecimalBase.clone({ precision: 80, toExpNeg: -100, toExpPos: 100 });

export function formatMoney(value: string | null, currency = 'USD', decimals: 0 | 1 | 2 = 2): string {
  if (value === null) return 'Not valued';
  const amount = new Decimal(value).toFixed(decimals);
  const [whole, fraction] = amount.split('.');
  const formatted = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',') + (fraction ? `.${fraction}` : '');
  return currency === 'USD' ? `${amount.startsWith('-') ? '-' : ''}$${formatted.replace(/^-/, '')}` : `${formatted} ${currency}`;
}

export function formatQuantity(value: string | null): string {
  if (value === null) return '—';
  const [whole, fraction] = new Decimal(value).toFixed().split('.');
  return whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',') + (fraction ? `.${fraction}` : '');
}
