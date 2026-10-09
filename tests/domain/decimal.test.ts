import { expect, it } from 'vitest';
import { formatMoney } from '../../src/lib/domain/decimal.ts';

it('formats source precision without fabricating cents or losing large decimal values', () => {
  expect(formatMoney('37120', 'USD', 0)).toBe('$37,120');
  expect(formatMoney('-12.35', 'EUR', 1)).toBe('-12.4 EUR');
  expect(formatMoney('9007199254740993.25')).toBe('$9,007,199,254,740,993.25');
  expect(formatMoney(null, 'USD', 0)).toBe('Not valued');
});
