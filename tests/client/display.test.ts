import { expect, it } from 'vitest';
import { attentionReason, calendarDate, checkedAt, combineStockGroups, compactMoney, compareAmounts, compareKnown, compareNames, dateTime, detailQuantity, formatDigits, knownTime, listMoney, localDay, matchOptions, overviewMoney, positionAvailability, positionName, pricedChainIntervals, positionPriceSeries, positionTrends, rollingParts, shortPrice, shortQuantity, staleLabel, staleSubject, startOfYear } from '../../src/lib/components/display';
import { applyNumberStyle } from '../../src/lib/client/number-style.svelte';
import type { Instrument, Position, Snapshot, ValuedItem } from '../../src/lib/domain/types';
import { isPlaceholderIcon, safeIconUrl, websiteIconUrls } from '../../src/lib/shared/icon-origins';
import { supportsChainHistory } from '../../src/lib/domain/holding-history.ts';
import { newInstrument, newPosition } from '../../src/lib/domain/records.ts';
import type { Account } from '../../src/lib/domain/types.ts';
import { Decimal } from '../../src/lib/domain/decimal';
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
  // The asset list marks a stale price or synced amount beside that figure and keeps a hand-entered value's text.
  expect([staleSubject(item, undefined), staleLabel(item, undefined)]).toEqual(['value', 'Needs confirmation']);
  expect([staleSubject({ ...item, source: 'market' }, undefined), staleLabel({ ...item, source: 'market' }, undefined)]).toEqual(['price', 'Price outdated']);
  expect([staleSubject({ ...item, source: 'debank' }, { stale: true, source: 'debank' }), staleLabel({ ...item, source: 'debank' }, { stale: true, source: 'debank' })]).toEqual(['amount', 'Not in latest sync']);
  // A wallet token priced within the last day is stale because of its DeBank amount, not its price.
  expect(staleSubject({ ...item, source: 'market', staleSyncedAmount: true, priceObservedAt: '2026-11-13T11:00:00Z' }, { stale: false, source: 'debank' })).toBe('amount');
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

it('formats a hover detail cut to eight decimals', () => {
  expect(detailQuantity('30238.2121957333457515304314671317686501869734332527370207397840419301064772403')).toBe('30,238.21219573');
  expect(detailQuantity('894.0939597315432')).toBe('894.09395973');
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
  expect(shortPrice('62.96', 'CNY')).toBe('CN¥62.96');
  expect(shortPrice('0.123456', 'EUR')).toBe('€0.1235');
  expect(shortPrice('0')).toBe('$0.00');
  expect(shortPrice(null)).toBe('—');
});

it('shows every figure in the number style from the settings', () => {
  try {
    applyNumberStyle({ numberFormat: 'space_comma', currencyFormat: 'code_after' });
    expect(shortPrice('-0.25')).toBe('-0,25 USD');
    expect(shortQuantity('1234567.891')).toBe('1 234 567,89');
    expect(listMoney('-12345.6')).toBe('-12 346 USD');
    expect(overviewMoney('0.4', undefined, true)).toBe('+<1 USD');
    expect(compactMoney('646800')).toBe('646,8K USD');
    applyNumberStyle({ numberFormat: 'dot_comma' });
    expect(compactMoney('-1234567')).toBe('-$1,2M');
    expect(formatDigits('12.0')).toBe('12,0');
  } finally { applyNumberStyle(undefined); }
  expect(compactMoney('646800')).toBe('$646.8K');
});

const now = Date.parse('2026-11-14T15:00:00Z');
const holding = (fields: Partial<ValuedItem>) => ({ positionId: 'p', name: 'HYPE', chainId: '999', assetType: 'crypto', currency: 'USD', instrumentKey: null, unitPrice: null, quoteUnitFactor: '1', fxRate: '1', quantity: '1', valueUsd: '1', ...fields }) as ValuedItem;
const snapshot = (timestamp: string, items: ValuedItem[], detailed = true) => ({ timestamp, detailed, items }) as Snapshot;

it('compares the price of one unit, so deposits and withdrawals do not count as a change', () => {
  // A week ago the wallet held 1.0254 HYPE at $87.23; now it holds 572.0123 HYPE at $72.38 after a large deposit.
  const snapshots = [
    snapshot('2026-11-07T00:10:00Z', [holding({ quantity: '1.0254', valueUsd: '89.445642' })]),
    snapshot('2026-11-13T00:10:00Z', [holding({ quantity: '1.0254', valueUsd: '76.94' })]),
    snapshot('2026-11-14T00:10:00Z', [holding({ quantity: '572.0123', valueUsd: '41402.25' })]),
    snapshot('2026-11-14T10:00:00Z', [holding({ valueUsd: '1' })], false)
  ];
  const week = positionTrends(snapshots, [holding({ quantity: '572.0123', valueUsd: '41402.25' })], 7, now).get('p')!;
  expect(week.change).toMatchObject({ kind: 'price', from: '87.23', since: '2026-11-07T00:10:00Z' });
  expect(Number(week.change!.percent)).toBeCloseTo(-17.02, 1);
  // The sparkline follows the price from the comparison point to now.
  expect(week.points.map(point => Math.round(point.value * 100) / 100)).toEqual([87.23, 75.03, 72.38, 72.38]);
  // A stablecoin whose balance swung from 16k to 28k stays flat.
  const usdc = (quantity: string, valueUsd: string) => holding({ name: 'USDC', chainId: '1', quantity, valueUsd });
  const stable = positionTrends([snapshot('2026-11-07T00:10:00Z', [usdc('16476.43', '16476.43')])], [usdc('28275.29', '28275.29')], 7, now).get('p')!;
  expect(stable.change).toMatchObject({ kind: 'price', percent: '0' });
  // Quoted prices use the quote, its unit factor and the FX rate.
  const quoted = (unitPrice: string) => holding({ unitPrice, quoteUnitFactor: '0.01', fxRate: '1.25', quantity: '10', valueUsd: '999' });
  expect(positionTrends([snapshot('2026-11-07T00:10:00Z', [quoted('200')])], [quoted('220')], 7, now).get('p')!.change).toMatchObject({ kind: 'price', from: '2.5', to: '2.75', percent: '10' });
});

it('reads the trimmed daily snapshots the change-column history sends, where null fields are left out', () => {
  // The server sends only detailed snapshots, without the flag, and only the fields that price a holding.
  const trimmed = [{ timestamp: '2026-11-07T00:10:00Z', items: [{ positionId: 'p', name: 'HYPE', chainId: '999', assetType: 'crypto' as const, currency: 'USD', quantity: '2', valueUsd: '160' }] }];
  const trend = positionTrends(trimmed, [holding({ quantity: '2', valueUsd: '180' })], 7, now).get('p')!;
  expect(trend.change).toMatchObject({ kind: 'price', from: '80', to: '90', percent: '12.5', since: '2026-11-07T00:10:00Z' });
});

it('keeps an asset\'s price history when a sync recreates its position or another position holds it', () => {
  const wbtc = (positionId: string, quantity: string, valueUsd: string, extra: Partial<ValuedItem> = {}) => holding({ positionId, name: 'WBTC', chainId: '1', quantity, valueUsd, ...extra });
  const snapshots = [
    snapshot('2026-11-07T00:10:00Z', [wbtc('old', '0.8153', '61968', { instrumentKey: 'erc20:1:0x2260' })]),
    snapshot('2026-11-13T00:10:00Z', [wbtc('older', '0.8162', '61341.69'), wbtc('other-wallet', '0.1', '7600')])
  ];
  // The current position is new and has no snapshot of its own; the same token on the same network supplies the history.
  const trend = positionTrends(snapshots, [wbtc('new', '0.8162', '56051')], 7, now).get('new')!;
  expect(trend.change).toMatchObject({ kind: 'price', since: '2026-11-07T00:10:00Z' });
  expect(Number(trend.change!.from)).toBeCloseTo(76006.38, 1);
  expect(trend.points).toHaveLength(3);
  // Cash in the same currency shares one price, so a new savings position still has a flat history.
  const cash = (positionId: string, quantity: string, name: string) => holding({ positionId, name, assetType: 'cash', chainId: null, quantity, valueUsd: quantity });
  expect(positionTrends([snapshot('2026-11-07T00:10:00Z', [cash('wio', '500', 'US dollar')])], [cash('savings', '30000', 'Savings')], 7, now).get('savings')!.change).toMatchObject({ kind: 'price', percent: '0' });
});

it('compares the whole value of a holding without an amount, and needs a snapshot at least half a period old', () => {
  const total = (valueUsd: string) => holding({ name: 'YMTC Pre-IPO', quantity: null, valueUsd, chainId: null });
  const snapshots = [snapshot('2026-10-15T00:10:00Z', [total('30000')]), snapshot('2026-11-14T00:10:00Z', [total('35000')])];
  expect(positionTrends(snapshots, [total('35000')], 30, now).get('p')!.change).toMatchObject({ kind: 'value', from: '30000', to: '35000', since: '2026-10-15T00:10:00Z' });
  // 24 hours ago is 15:00 on the 13th; today's 00:10 snapshot (15 hours old) is close enough.
  expect(positionTrends(snapshots, [total('35000')], 1, now).get('p')!.change).toMatchObject({ kind: 'value', percent: '0', since: '2026-11-14T00:10:00Z' });
  expect(positionTrends([snapshot('2026-11-14T12:00:00Z', [total('1')])], [total('2')], 1, now).get('p')!.change).toBeNull();
  expect(positionTrends(snapshots, [holding({ valueUsd: null })], 7, now).get('p')).toBeUndefined();
});

it('compares market-priced holdings with their market price history and others with saved snapshots', () => {
  const now = Date.parse('2026-11-14T12:00:00Z');
  const hour = 3_600_000;
  const item = (positionId: string, unitPrice: string): ValuedItem => ({ key: positionId, accountId: 'a', accountName: 'Wallet', accountKind: 'evm', positionId, instrumentId: null, instrumentKey: null, name: positionId, assetType: 'crypto', category: 'crypto', kind: 'position', direction: 'asset', chainId: '1', protocol: null, valueUsd: unitPrice, quantity: '1', unitPrice, quoteUnitFactor: '1', fxRate: '1', currency: 'USD', includedInTotal: true, includedInAllocation: true, observedAt: null, priceObservedAt: null, priceKind: 'delayed', source: 'market', stale: false });
  const position = (id: string, instrumentId: string) => ({ id, valuationMode: 'market', instrumentId }) as Position;
  const instruments = [{ id: 'eth', currency: 'USD', quoteUnitFactor: '1' }, { id: 'cny', currency: 'CNY', quoteUnitFactor: '1' }] as Instrument[];
  const history = { eth: Array.from({ length: 49 }, (_, index) => [Math.floor((now - (48 - index) * hour) / 1000), String(1000 + index)] as [number, string]), cny: [[Math.floor((now - 24 * hour) / 1000), '1']] as [number, string][] };
  const series = positionPriceSeries([position('p-eth', 'eth'), position('p-cny', 'cny')], instruments, history);
  // Without today's exchange rate a foreign-currency history cannot be shown in USD.
  expect(series.has('p-cny')).toBe(false);
  const fx = { id: 'fx:CNY', instrumentId: null, currency: 'CNY', price: '0.14', kind: 'fx', source: 'test', observedAt: '2026-11-14T00:00:00Z', fetchedAt: '2026-11-14T00:00:00Z', dataDate: '2026-11-14', stale: false } as const;
  expect(positionPriceSeries([position('p-cny', 'cny')], instruments, history, [fx]).get('p-cny')?.[0].value.toFixed()).toBe('0.14');
  const saved = { timestamp: new Date(now - 24 * hour).toISOString(), detailed: true, items: [item('p-eth', '500'), item('p-stock', '50')] } as Snapshot;
  const trends = positionTrends([saved], [item('p-eth', '1100'), item('p-stock', '55')], 1, now, series);
  // The market point from 24 hours ago (1024), not the rounded DeBank-era snapshot price (500).
  expect(trends.get('p-eth')?.change).toMatchObject({ kind: 'price', from: '1024', to: '1100' });
  expect(trends.get('p-eth')?.points.length).toBeGreaterThan(20);
  expect(trends.get('p-stock')?.change).toMatchObject({ from: '50', to: '55', percent: '10' });
  // History that does not reach back to the comparison window falls back to snapshots.
  const short = positionPriceSeries([position('p-eth', 'eth')], instruments, { eth: history.eth.slice(-3) });
  expect(positionTrends([saved], [item('p-eth', '1100')], 1, now, short).get('p-eth')?.change?.from).toBe('500');
});

it('names the DeBank sync as the reason when a market-priced wallet holding has an old amount', () => {
  const now = Date.parse('2026-11-14T12:00:00Z');
  const item = { valueUsd: '1', stale: true, staleSyncedAmount: true, source: 'market', observedAt: '2026-11-12T12:00:00Z', priceObservedAt: '2026-11-14T11:00:00Z' } as ValuedItem;
  expect(attentionReason(item, { stale: false, source: 'debank' }, now)).toBe('Last DeBank sync 2 days ago');
  expect(staleLabel(item, { stale: false, source: 'debank' })).toBe('Sync outdated');
  expect(staleLabel({ ...item, staleSyncedAmount: false, priceObservedAt: '2026-11-12T11:00:00Z' }, { stale: false, source: 'debank' })).toBe('Price outdated');
});

it('uses one price per asset from saved snapshots, so the same token changes alike in every wallet', () => {
  const now = Date.parse('2026-11-14T12:00:00Z');
  const item = (positionId: string, valueUsd: string, quantity: string, source: ValuedItem['source'] = 'market'): ValuedItem => ({ key: positionId, accountId: positionId, accountName: 'Wallet', accountKind: 'evm', positionId, instrumentId: 'hype', instrumentKey: 'native:999', name: 'HYPE', assetType: 'crypto', category: 'crypto', kind: 'position', direction: 'asset', chainId: '999', protocol: null, valueUsd, quantity, unitPrice: null, quoteUnitFactor: '1', fxRate: '1', currency: 'USD', includedInTotal: true, includedInAllocation: true, observedAt: null, priceObservedAt: null, priceKind: 'delayed', source, stale: false });
  // DeBank valued the two holdings at different prices; the large holding's price is the asset's.
  const saved = { timestamp: new Date(now - 86_400_000).toISOString(), detailed: true, items: [item('small', '100', '1.4', 'debank'), item('large', '7200', '100', 'debank')] } as Snapshot;
  const current = [{ ...item('small', '102', '1.4'), unitPrice: '73' }, { ...item('large', '7300', '100'), unitPrice: '73' }];
  const trends = positionTrends([saved], current, 1, now);
  expect(trends.get('small')?.change).toMatchObject({ from: '72', to: '73' });
  expect(trends.get('large')?.change).toMatchObject({ from: '72', to: '73' });
  // A hand-entered price stays the position's own.
  const manual = positionTrends([saved], [{ ...item('small', '105', '1.4', 'manual'), unitPrice: '75' }], 1, now).get('small')?.change;
  expect(manual?.from).toBe(new Decimal(100).div('1.4').toFixed());
});

it('sorts amounts, times and names either way and keeps unknown values last', () => {
  const amounts = ['9', null, '100', '-5', undefined, '10.5'];
  expect([...amounts].sort((a, b) => compareAmounts(a, b, true))).toEqual(['100', '10.5', '9', '-5', null, undefined]);
  expect([...amounts].sort((a, b) => compareAmounts(a, b, false))).toEqual(['-5', '9', '10.5', '100', null, undefined]);
  expect(knownTime('2026-02-01T00:00:00Z')).toBe(Date.parse('2026-02-01T00:00:00Z'));
  expect([knownTime('not a date'), knownTime(''), knownTime(null), knownTime(undefined)]).toEqual([null, null, null, null]);
  const times = ['2026-01-01T00:00:00Z', 'not a date', '2026-02-01T00:00:00Z'].map(knownTime);
  expect([...times].sort((a, b) => compareKnown(a, b, (left, right) => left - right, true))).toEqual([times[2], times[0], null]);
  expect(['Wallet 10', 'wallet 2', 'Alpha'].sort(compareNames)).toEqual(['Alpha', 'wallet 2', 'Wallet 10']);
  expect(compareNames('ledger', 'Ledger')).toBe(0);
});

it('rolls only the digits that changed, aligned from the right', () => {
  expect(rollingParts('$1,234.56', '$1,234.57')).toEqual([{ text: '$1,234.5' }, { text: '7', old: '6' }]);
  expect(rollingParts('$1,234.56', '$1,240.06')).toEqual([{ text: '$1,2' }, { text: '4', old: '3' }, { text: '0', old: '4' }, { text: '.' }, { text: '0', old: '5' }, { text: '6' }]);
  // A longer number: new leading digits roll in from nothing, and the comma and the sign just appear.
  expect(rollingParts('$999.99', '$1,000.01')).toEqual([{ text: '$' }, { text: '1', old: '' }, { text: ',' }, { text: '0', old: '9' }, { text: '0', old: '9' }, { text: '0', old: '9' }, { text: '.' }, { text: '0', old: '9' }, { text: '1', old: '9' }]);
  expect(rollingParts('$1,000.01', '$999.99')).toEqual([{ text: '$' }, { text: '9', old: '0' }, { text: '9', old: '0' }, { text: '9', old: '0' }, { text: '.' }, { text: '9', old: '0' }, { text: '9', old: '1' }]);
  expect(rollingParts('1.50 EUR', '1.50 EUR')).toEqual([{ text: '1.50 EUR' }]);
});

it('prices native balances only within verified, consistent on-chain intervals', () => {
  const at = (seconds: number) => new Date(seconds * 1000).toISOString();
  const point = (time: number, quantity: string, source: 'manual' | 'blockscout' = 'blockscout') => ({ at: at(time), quantity, source, unitPriceUsd: null, valueUsd: null });
  const holdings = [point(100, '0.5'), point(200, '1.0'), point(300, '2'), point(400, '0', 'manual'), point(500, '1')];
  const position = { id: 'position', direction: 'asset' } as Position;
  const instrument = { id: 'ETH', currency: 'USD', native: true, chainId: '1', quoteUnitFactor: '1' } as Instrument;
  // A saved quantity contradicts the second interval. The manual entry and everything outside are observations only.
  const snapshots = [{ timestamp: at(220), items: [{ positionId: 'position', name: 'ETH', currency: 'USD', assetType: 'crypto' as const, quantity: '9' }] }];
  const prices: [number, string][] = [50, 100, 150, 200, 250, 350, 450, 550].map(time => [time, '35.1']);
  const history = { snapshots, prices: { ETH: prices } };
  expect(pricedChainIntervals(holdings, history, position, instrument)).toEqual([{ at: at(150), quantity: '0.5', unitPriceUsd: '35.1', valueUsd: '17.55' }]);
  expect(pricedChainIntervals(holdings, history, position, { ...instrument, native: false })).toEqual([]);
  expect(pricedChainIntervals(holdings, history, position, { ...instrument, currency: 'GBP' })).toEqual([]);
});

it('uses a restored Bitcoin instrument’s provider identity for import and its local ID for interval prices', () => {
  const btc = newInstrument({ id: '00000000-0000-4000-8000-000000000123', name: 'Bitcoin', symbol: 'BTC', assetType: 'crypto',
    provider: 'defillama', providerId: 'coingecko:bitcoin' });
  const wallet = { id: 'wallet', kind: 'bitcoin', source: 'bitcoin', bitcoinXpub: 'test-watch-key' } as Account;
  const position = newPosition({ id: 'holding', ownerId: 'owner', accountId: wallet.id, name: 'Bitcoin', assetType: 'crypto',
    instrumentId: btc.id, source: 'bitcoin', observedAt: '2026-01-01T00:00:00.000Z' });
  expect(supportsChainHistory(position, wallet, btc)).toBe(true);
  expect(supportsChainHistory(position, { ...wallet, source: 'manual' }, btc)).toBe(false);
  expect(supportsChainHistory({ ...position, source: 'manual' }, wallet, btc)).toBe(false);
  expect(supportsChainHistory(position, wallet, { ...btc, providerId: 'coingecko:wrapped-bitcoin' })).toBe(false);
  const at = (seconds: number) => new Date(seconds * 1000).toISOString();
  const balances = [100, 200].map(time => ({ at: at(time), quantity: '0.125', source: 'bitcoin' as const, unitPriceUsd: null, valueUsd: null }));
  const history = { snapshots: [], prices: { [btc.id]: [[150, '80000'] as [number, string]] } };
  expect(pricedChainIntervals(balances, history, position, btc)).toEqual([{ at: at(150), quantity: '0.125', unitPriceUsd: '80000', valueUsd: '10000' }]);
});
