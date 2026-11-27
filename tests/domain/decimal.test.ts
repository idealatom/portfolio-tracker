import { expect, it } from 'vitest';
import { centsDecimal, DEFAULT_NUMBER_STYLE, detailDecimal, formatMoney, formatQuantity, type NumberStyle } from '../../src/lib/domain/decimal.ts';

const style = (numberFormat: NumberStyle['numberFormat'], currencyFormat: NumberStyle['currencyFormat'] = 'symbol_before'): NumberStyle => ({ numberFormat, currencyFormat });

it('formats source precision without fabricating cents or losing large decimal values', () => {
  expect(formatMoney('37120', 'USD', 0, DEFAULT_NUMBER_STYLE)).toBe('$37,120');
  expect(formatMoney('-12.35', 'EUR', 1, DEFAULT_NUMBER_STYLE)).toBe('-€12.4');
  expect(formatMoney('9007199254740993.25', 'USD', 2, DEFAULT_NUMBER_STYLE)).toBe('$9,007,199,254,740,993.25');
  expect(formatMoney(null, 'USD', 0, DEFAULT_NUMBER_STYLE)).toBe('Not valued');
});

it('cuts money to the cent, whatever the asset', () => {
  expect(centsDecimal('11263.52500232315304314671317686501869734332527370207397840419301064772403')).toBe('11263.53');
  expect(centsDecimal('-1234.5')).toBe('-1234.50');
  expect(centsDecimal('9007199254740993.255')).toBe('9007199254740993.26');
});

it('cuts an amount to eight decimals, or eight significant digits below 1, and keeps bitcoin whole', () => {
  expect(detailDecimal('30238.2121957333457515304314671317686501869734332527370207397840419301064772403')).toBe('30238.21219573');
  expect(detailDecimal('1.234567890123456789')).toBe('1.23456789');
  expect(detailDecimal('0.12345678')).toBe('0.12345678');
  expect(detailDecimal('0.0000123456789123')).toBe('0.000012345679');
  expect(detailDecimal('-0.5000000001234')).toBe('-0.5');
  expect(detailDecimal('1500')).toBe('1500');
  expect(detailDecimal('0')).toBe('0');
});

it('groups digits and marks decimals in each number format', () => {
  expect(formatQuantity('-1234567.891', style('comma_dot'))).toBe('-1,234,567.891');
  expect(formatQuantity('-1234567.891', style('space_comma'))).toBe('-1 234 567,891');
  expect(formatQuantity('-1234567.891', style('dot_comma'))).toBe('-1.234.567,891');
  expect(formatQuantity('-1234567.891', style('apostrophe_dot'))).toBe('-1’234’567.891');
  expect(formatQuantity('999', style('dot_comma'))).toBe('999');
});

it('puts the currency sign or code on the chosen side, after a minus sign', () => {
  const amount = (currency: string, currencyFormat: NumberStyle['currencyFormat'], value = '-1234.5') => formatMoney(value, currency, 2, style('space_comma', currencyFormat));
  expect(amount('USD', 'symbol_before')).toBe('-$1 234,50');
  expect(amount('USD', 'symbol_after')).toBe('-1 234,50 $');
  expect(amount('USD', 'code_before')).toBe('-USD 1 234,50');
  expect(amount('USD', 'code_after')).toBe('-1 234,50 USD');
  // English signs keep dollars apart; a currency without a sign shows its code, set off by a space.
  expect(amount('CAD', 'symbol_before', '5')).toBe('CA$5,00');
  expect(amount('CHF', 'symbol_before', '5')).toBe('CHF 5,00');
  expect(amount('EUR', 'symbol_after', '5')).toBe('5,00 €');
});
