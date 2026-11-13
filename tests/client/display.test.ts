import { expect, it } from 'vitest';
import { calendarDate, checkedAt, combineStockGroups, dateTime, localDay } from '../../src/lib/components/display';
import type { ValuationGroup } from '../../src/lib/domain/types';

it('defaults to 24-hour time and respects the chosen clock and timezone including DST', () => {
  expect(dateTime('2026-07-01T00:05:00Z')).toBe('Jul 1, 2026, 00:05');
  expect(dateTime('2026-07-01T17:30:00Z', { timezone: 'UTC', timeFormat: '12h' })).toBe('Jul 1, 2026, 5:30 PM');
  expect(dateTime('2026-07-01T17:30:00Z', { timezone: 'America/New_York' })).toBe('Jul 1, 2026, 13:30');
  expect(dateTime('2026-01-01T17:30:00Z', { timezone: 'America/New_York' })).toBe('Jan 1, 2026, 12:30');
});

it('combines legacy fund and equity summaries without rewriting saved values or losing precision', () => {
  const groups: ValuationGroup[] = [
    { key: 'equity', label: 'equity', valueUsd: '120.15', sharePercent: '30.5', missingCount: 0, precision: 'rounded', roundingErrorUsd: '0.005' },
    { key: 'cash', label: 'cash', valueUsd: '40', sharePercent: '10', missingCount: 0 },
    { key: 'fund', label: 'fund', valueUsd: '80.25', sharePercent: '20.5', missingCount: 0, precision: 'rounded', roundingErrorUsd: '0.05' }
  ];
  const saved = structuredClone(groups);
  expect(combineStockGroups(groups)).toEqual([
    { key: 'equity', label: 'Stocks', valueUsd: '200.4', sharePercent: '51', missingCount: 0, precision: 'rounded', roundingErrorUsd: '0.055' },
    groups[1]
  ]);
  expect(groups).toEqual(saved);
});

it('retains missing values and unknown rounding uncertainty when combining stock summaries', () => {
  expect(combineStockGroups([
    { key: 'fund', label: 'fund', valueUsd: '100', sharePercent: null, missingCount: 2, precision: 'rounded' },
    { key: 'equity', label: 'equity', valueUsd: '-20', sharePercent: null, missingCount: 1 }
  ])).toEqual([{ key: 'equity', label: 'Stocks', valueUsd: '80', sharePercent: null, missingCount: 3, precision: 'rounded', roundingErrorUsd: null }]);
});

it('shows unlock dates as calendar days without a time, independent of the viewer timezone', () => {
  expect(calendarDate('2027-04-22T00:00:00.000Z')).toBe('Apr 22, 2027');
  expect(calendarDate('2026-10-30T18:45:00+08:00')).toBe('Oct 30, 2026');
  expect(calendarDate(null)).toBe('Not available');
});

it('turns a checked-on day into an instant without losing an unchanged original', () => {
  const original = '2026-01-05T09:30:00.000Z';
  expect(checkedAt(localDay(original), original)).toBe(original);
  const now = Date.now();
  expect(Math.abs(Date.parse(checkedAt(localDay())) - now)).toBeLessThan(5000);
  const past = checkedAt('2025-03-10');
  expect(localDay(past)).toBe('2025-03-10');
  expect(new Date(past).getHours()).toBe(12);
});
