import { expect, it } from 'vitest';
import { attentionReason, calendarDate, checkedAt, combineStockGroups, dateTime, localDay, matchOptions, positionName, startOfYear } from '../../src/lib/components/display';
import type { ValuedItem } from '../../src/lib/domain/types';
import { isPlaceholderIcon, safeIconUrl, websiteIconUrls } from '../../src/lib/shared/icon-origins';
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

it('starts year to date at local midnight on 1 January in the chosen time zone', () => {
  const now = Date.parse('2026-11-13T12:00:00Z');
  expect(new Date(startOfYear('UTC', now)).toISOString()).toBe('2026-01-01T00:00:00.000Z');
  expect(new Date(startOfYear('Asia/Dubai', now)).toISOString()).toBe('2025-12-31T20:00:00.000Z');
  expect(new Date(startOfYear('America/New_York', now)).toISOString()).toBe('2026-01-01T05:00:00.000Z');
  // 31 December 21:00 UTC is already the new year in Dubai.
  expect(new Date(startOfYear('Asia/Dubai', Date.parse('2026-12-31T21:00:00Z'))).toISOString()).toBe('2026-12-31T20:00:00.000Z');
});

it('says why an item needs attention and names protocol-only DeFi positions', () => {
  const now = Date.parse('2026-11-13T12:00:00Z');
  const item = { valueUsd: '35000', stale: true, source: 'manual', observedAt: '2026-10-21T12:00:00Z', priceObservedAt: '2026-10-21T12:00:00Z' } as ValuedItem;
  expect(attentionReason(item, undefined, now)).toBe('Value confirmed 23 days ago');
  expect(attentionReason({ ...item, source: 'debank' }, { stale: true, source: 'debank' }, now)).toBe('Not in the latest DeBank sync');
  expect(attentionReason({ ...item, stale: false }, undefined, now)).toBe('Balance confirmed 23 days ago');
  expect(attentionReason({ ...item, valueUsd: null }, undefined, now)).toBe('Missing valuation');
  expect(positionName({ name: 'DeFi position', kind: 'defi', protocol: 'Aave V3' })).toBe('Aave V3');
  expect(positionName({ name: 'WBTC', kind: 'defi', protocol: 'Aave V3' })).toBe('WBTC');
});

it('looks up a website icon by hostname only and skips the services\' generic placeholders', () => {
  const [duckDuckGo, google] = websiteIconUrls('https://www.ymtc.com/en/about?ref=secret');
  expect(duckDuckGo).toBe('https://icons.duckduckgo.com/ip3/www.ymtc.com.ico');
  expect(google).toBe('https://t1.gstatic.com/faviconV2?client=SOCIAL&type=FAVICON&fallback_opts=TYPE,SIZE,URL&size=64&url=http%3A%2F%2Fwww.ymtc.com');
  expect([duckDuckGo, google].map(url => safeIconUrl(url))).toEqual([duckDuckGo, google]);
  expect(websiteIconUrls('http://ymtc.com')).toEqual([]);
  expect(isPlaceholderIcon(duckDuckGo, 48, 48)).toBe(true);
  expect(isPlaceholderIcon(duckDuckGo, 16, 16)).toBe(false);
  expect(isPlaceholderIcon(google, 16, 16)).toBe(true);
  expect(isPlaceholderIcon(google, 48, 48)).toBe(false);
  expect(isPlaceholderIcon('https://static.debank.com/logo.png', 48, 48)).toBe(false);
});

it('ranks select matches by label start, then word start, then any substring, keeping the given order within a rank', () => {
  const options = ['AWG · Aruban Florin', 'BYN · Belarusian Ruble', 'EUR · Euro', 'RUB · Russian Ruble', 'XYZ · Scrub Ruble'].map(label => ({ label }));
  expect(matchOptions(options, ' Rub ').map(option => option.label)).toEqual(['RUB · Russian Ruble', 'BYN · Belarusian Ruble', 'XYZ · Scrub Ruble', 'AWG · Aruban Florin']);
  expect(matchOptions(options, 'russian rub').map(option => option.label)).toEqual(['RUB · Russian Ruble']);
  expect(matchOptions(options, '')).toBe(options);
  expect(matchOptions(options, 'nothing')).toEqual([]);
});
