import { expect, it } from 'vitest';
import { attentionReason, calendarDate, checkedAt, combineStockGroups, dateTime, localDay, matchOptions, positionAvailability, positionName, positionTrends, shortPrice, shortQuantity, startOfYear } from '../../src/lib/components/display';
import type { Position, Snapshot, ValuedItem } from '../../src/lib/domain/types';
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

it('gives holdings inside wallet-total accounts unknown availability unless a lock is recorded', () => {
  const position = { closed: false, unlockAt: null, locked: false } as unknown as Position;
  const now = '2026-11-14T12:00:00Z';
  expect(positionAvailability(position, { valuationMode: 'detailed' }, now)).toBe('available');
  expect(positionAvailability(position, { valuationMode: 'account_total' }, now)).toBe('unknown');
  expect(positionAvailability({ ...position, unlockAt: '2027-01-01T00:00:00Z' }, { valuationMode: 'account_total' }, now)).toBe('locked');
  expect(positionAvailability({ ...position, locked: true }, { valuationMode: 'detailed' }, now)).toBe('locked');
  expect(positionAvailability({ ...position, unlockAt: '2026-11-01T00:00:00Z', locked: true }, { valuationMode: 'detailed' }, now)).toBe('available');
});

it('shortens list amounts and prices without losing their sign', () => {
  expect(shortQuantity('193.798449612403')).toBe('193.7984');
  expect(shortQuantity('1234567.891')).toBe('1,234,567.89');
  expect(shortQuantity('0.000012345678')).toBe('0.00001235');
  expect(shortQuantity('-2.5')).toBe('-2.5');
  expect(shortQuantity('0')).toBe('0');
  expect(shortQuantity(null)).toBe('—');
  expect(shortPrice('51.042854570553988356041')).toBe('$51.04');
  expect(shortPrice('0.0000123456')).toBe('$0.00001235');
  expect(shortPrice('0.0456789')).toBe('$0.04568');
  expect(shortPrice('0.5')).toBe('$0.50');
  expect(shortPrice('1.1')).toBe('$1.10');
  expect(shortPrice('-0.25')).toBe('-$0.25');
  expect(shortPrice('62.96', 'CNY')).toBe('62.96 CNY');
  expect(shortPrice('0.123456', 'EUR')).toBe('0.1235 EUR');
  expect(shortPrice('0')).toBe('$0.00');
  expect(shortPrice(null)).toBe('—');
});

it('measures a period\'s value change against the saved daily snapshot closest to its start', () => {
  const now = Date.parse('2026-11-14T15:00:00Z');
  const item = (valueUsd: string | null, quantity: string | null = '10') => ({ positionId: 'p', valueUsd, quantity }) as ValuedItem;
  const snapshot = (timestamp: string, items: ValuedItem[], detailed = true) => ({ timestamp, detailed, items }) as Snapshot;
  const snapshots = [
    snapshot('2026-10-15T00:10:00Z', [item('50')]),
    snapshot('2026-11-06T00:10:00Z', [item('80')]),
    snapshot('2026-11-07T00:10:00Z', [item('90')]),
    snapshot('2026-11-13T00:10:00Z', [item('95')]),
    snapshot('2026-11-14T00:10:00Z', [item('100', '12')]),
    snapshot('2026-11-14T10:00:00Z', [item('1')], false)
  ];
  const day = positionTrends(snapshots, [item('110', '12'), item(null)], 1, now).get('p')!;
  // 24 hours ago is 15:00 on the 13th; today's 00:10 snapshot (15 hours old) is closer than yesterday's.
  expect(day.change).toEqual({ changeUsd: '10', percent: '10', since: '2026-11-14T00:10:00Z', amountChanged: false });
  expect(day.points.map(point => point.value)).toEqual([100, 110]);
  const week = positionTrends(snapshots, [item('110', '12')], 7, now).get('p')!;
  expect(week.change).toMatchObject({ changeUsd: '20', since: '2026-11-07T00:10:00Z', amountChanged: true });
  expect(Number(week.change!.percent)).toBeCloseTo(22.22, 2);
  // The sparkline starts at the comparison point, so it agrees with the figure beside it.
  expect(week.points.map(point => point.value)).toEqual([90, 95, 100, 110]);
  expect(positionTrends(snapshots, [item('110')], 30, now).get('p')!.change).toMatchObject({ changeUsd: '60', percent: '120', since: '2026-10-15T00:10:00Z' });
  expect(positionTrends([snapshot('2026-11-14T12:00:00Z', [item('100')])], [item('110')], 1, now).get('p')!.change).toBeNull();
  expect(positionTrends(snapshots, [{ ...item('-120'), positionId: 'p' }], 1, now).get('p')!.change!.percent).toBe('-220');
});
