import { expect, it } from 'vitest';
import { dateTime } from '../../src/lib/components/display';

it('defaults to 24-hour time and respects the chosen clock and timezone including DST', () => {
  expect(dateTime('2026-07-01T00:05:00Z')).toBe('Jul 1, 2026, 00:05');
  expect(dateTime('2026-07-01T17:30:00Z', { timezone: 'UTC', timeFormat: '12h' })).toBe('Jul 1, 2026, 5:30 PM');
  expect(dateTime('2026-07-01T17:30:00Z', { timezone: 'America/New_York' })).toBe('Jul 1, 2026, 13:30');
  expect(dateTime('2026-01-01T17:30:00Z', { timezone: 'America/New_York' })).toBe('Jan 1, 2026, 12:30');
});
