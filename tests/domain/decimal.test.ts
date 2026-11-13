import { expect, it } from 'vitest';
import { formatMoney, formatPrice, formatQuantity } from '../../src/lib/domain/decimal.ts';

it('formats source precision without fabricating cents or losing large decimal values', () => {
  expect(formatMoney('37120', 'USD', 0)).toBe('$37,120');
  expect(formatMoney('-12.35', 'EUR', 1)).toBe('-12.4 EUR');
  expect(formatMoney('9007199254740993.25')).toBe('$9,007,199,254,740,993.25');
  expect(formatMoney(null, 'USD', 0)).toBe('Not valued');
});

it('shows quantities exactly by default and rounds them for display only when asked', () => {
  expect(formatQuantity('193.798449612403')).toBe('193.798449612403');
  expect(formatQuantity('1234567.000000000001')).toBe('1,234,567.000000000001');
  expect(formatQuantity(null)).toBe('—');
  expect(formatQuantity('193.798449612403', 6)).toBe('193.798');
  expect(formatQuantity('42350.18', 6)).toBe('42,350.18');
  expect(formatQuantity('1234567.891', 6)).toBe('1,234,567.89');
  expect(formatQuantity('220', 6)).toBe('220');
  expect(formatQuantity('0.85', 6)).toBe('0.85');
  expect(formatQuantity('0.000123456789', 6)).toBe('0.000123457');
  expect(formatQuantity('-3240.905', 6)).toBe('-3,240.91');
  expect(formatQuantity('0', 6)).toBe('0');
});

it('formats unit prices with cents from 1 upward and significant digits below 1', () => {
  expect(formatPrice('51.042854570553988356041053958345837584778824800432146929956185102934997899285756')).toBe('$51.04');
  expect(formatPrice('10.32', 'USD')).toBe('$10.32');
  expect(formatPrice('1234.5', 'EUR')).toBe('1,234.50 EUR');
  expect(formatPrice('0.0234')).toBe('$0.0234');
  expect(formatPrice('0.00001234567')).toBe('$0.00001235');
  expect(formatPrice('-0.5')).toBe('-$0.5');
  expect(formatPrice('0')).toBe('$0.00');
  expect(formatPrice(null)).toBe('Not available');
});
