import { Decimal } from './decimal.ts';
import type { Snapshot, ValuationGroup } from './types.ts';
import { isDecimal, isUuid } from './validation.ts';

export const DAY = 86400;
export const networks = ['1', '10', '8453', '42161', '137', '56', '43114', '100', '534352'];
export type Sample = [seconds: number, value: string];
export interface BalanceSeries {
  accountId: string;
  chain: string;
  token: string;
  symbol: string;
  source: 'Esplora' | 'Blockscout' | 'Archive RPC';
  until: number; // exclusive, never beyond the first actual observation
  events: Sample[];
  prices: Sample[];
  /** Isolated archive reads have no authority over intervening days. */
  sampled?: boolean;
}
export interface ScanResult {
  series: BalanceSeries[];
  gaps: string[];
}
export interface ScanReport {
  accountId: string;
  chain: string;
  run: string;
  status: 'pending' | 'running' | 'ready' | 'applied' | 'cancelled';
  gaps: string[];
  first: number | null;
  events: number;
  assets: number;
  unpriced: number;
  details?: string[];
  active: boolean;
}
export const identity = (s: BalanceSeries) => [s.accountId, s.chain, s.token].join(':');
export function validSeries(s: BalanceSeries) {
  const samples = (a: Sample[], price = false) =>
    Array.isArray(a) &&
    a.every(
      (v, i) =>
        Array.isArray(v) &&
        v.length === 2 &&
        Number.isSafeInteger(v[0]) &&
        v[0] > (a[i - 1]?.[0] ?? 0) &&
        v[0] < s.until &&
        isDecimal(v[1]) &&
        (!price || new Decimal(v[1]).gt(0))
    );
  return (
    !!s &&
    isUuid(s.accountId) &&
    typeof s.symbol === 'string' &&
    /^[\p{L}\p{N}.$_+ -]{1,48}$/u.test(s.symbol) &&
    (s.chain === 'btc'
      ? s.source === 'Esplora' && s.token === 'native'
      : networks.includes(s.chain) &&
        ['Blockscout', 'Archive RPC'].includes(s.source) &&
        typeof s.token === 'string' &&
        /^(native|0x[0-9a-f]{40})$/.test(s.token)) &&
    Number.isSafeInteger(s.until) &&
    s.until <= Date.now() / 1000 &&
    (s.sampled === undefined || typeof s.sampled === 'boolean') &&
    samples(s.events) &&
    s.events.length > 0 &&
    samples(s.prices, true)
  );
}

/** Last confirmed change, never a later transfer. */
export function asOf(points: Sample[], time: number) {
  let low = 0,
    high = points.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (points[mid][0] <= time) low = mid + 1;
    else high = mid;
  }
  return points[low - 1] as Sample | undefined;
}

export function atTime(s: BalanceSeries, time: number) {
  const sample = asOf(s.events, time);
  if (!sample || time >= s.until || (s.sampled && Math.floor(time / DAY) !== Math.floor(sample[0] / DAY))) return;
  const quantity = sample[1];
  const quote = asOf(s.prices, time);
  const price = quote && time - quote[0] < DAY ? quote[1] : null;
  const value = new Decimal(quantity).isZero() ? '0' : price ? new Decimal(quantity).times(price).toFixed() : null;
  return { accountId: s.accountId, chain: s.chain, token: s.token, source: s.source, symbol: s.symbol, quantity, price, value };
}

export interface HistoryInfo {
  original: string | null;
  parts: NonNullable<ReturnType<typeof atTime>>[];
}
export type ChartSnapshot = Snapshot & { reconstruction?: HistoryInfo; unavailable?: boolean };

function add(groups: ValuationGroup[], key: string, label: string, usd: string | null) {
  let row = groups.find((g) => g.key === key);
  if (!row) {
    row = { key, label, valueUsd: '0', missingCount: 0, sharePercent: null };
    groups.push(row);
  }
  if (usd === null) row.missingCount++;
  else row.valueUsd = new Decimal(row.valueUsd).plus(usd).toFixed();
}

/** Generate a view only. No synthetic point enters the ledger or performance calculations. */
export function reconstruct(
  recorded: Snapshot[],
  series: BalanceSeries[],
  labels: Map<string, string>,
  from: number,
  to: number,
  observedStart: number,
  accountId?: string,
  covered?: (point: Snapshot, id: string) => boolean
): ChartSnapshot[] {
  const rows = series.filter((s) => (!accountId || s.accountId === accountId) && s.until > from && s.events[0][0] <= to);
  if (!rows.length) return recorded;
  const result: ChartSnapshot[] = [];
  const times = new Set<number>();
  for (const s of rows) {
    const start = Math.max(from, s.events[0][0]);
    const end = Math.min(to, s.until - 1, accountId ? Infinity : observedStart - 1);
    for (let t = Math.floor(start / DAY) * DAY + DAY - 1; t <= end; t += DAY) times.add(t);
    for (const [t] of s.events) if (t >= start && t <= end) times.add(t);
    if (end >= start) times.add(Math.floor(end));
  }
  function project(time: number, point?: Snapshot): ChartSnapshot | undefined {
    const parts: HistoryInfo['parts'] = [];
    const accounts = point?.summaries?.accounts ?? [];
    if (point && !point.summaries) return point;
    for (const s of rows) {
      const part = atTime(s, time);
      if (!part || (point && covered?.(point, s.accountId))) continue;
      const saved = accounts.find((a) => a.key === s.accountId);
      if (saved && (!saved.missingCount || !new Decimal(saved.valueUsd).isZero())) continue;
      if (part.value === '0' && asOf(s.events, time)?.[0] !== time) continue;
      parts.push(part);
    }
    if (!parts.length) return point;
    const stamp = new Date(time * 1000).toISOString();
    const base: Snapshot = point ?? {
      id: 'history:' + time,
      ownerId: '',
      timestamp: stamp,
      reason: 'import',
      idempotencyKey: '',
      calculationVersion: '1',
      compositionKey: '',
      quality: 'partial',
      carryOnly: false,
      detailed: false,
      items: [],
      valueUsd: '0',
      assetsUsd: '0',
      liabilitiesUsd: '0',
      valuedCount: 0,
      totalCount: 0,
      latestObservedAt: null
    };
    const summaries = {
      accounts: accounts.map((g) => ({ ...g })),
      categories: (point?.summaries?.categories ?? []).map((g) => ({ ...g }))
    };
    const known = parts.filter((p) => p.value !== null);
    const delta = known.reduce((n, p) => n.plus(p.value!), new Decimal(0));
    for (const p of parts) {
      add(summaries.accounts, p.accountId, labels.get(p.accountId) ?? 'Wallet', p.value);
      add(summaries.categories, 'crypto', 'crypto', p.value);
    }
    for (const g of [...summaries.accounts, ...summaries.categories]) g.sharePercent = null;
    return {
      ...base,
      summaries,
      quality: 'partial',
      carryOnly: false,
      compositionKey: 'backfill:' + base.compositionKey,
      valueUsd: new Decimal(base.valueUsd).plus(delta).toFixed(),
      assetsUsd: new Decimal(base.assetsUsd).plus(delta).toFixed(),
      totalCount: base.totalCount + parts.length,
      valuedCount: base.valuedCount + known.length,
      reconstruction: { original: point?.valueUsd ?? null, parts },
      unavailable: !base.valuedCount && !known.length
    };
  }
  for (const point of recorded) {
    const time = Math.floor(Date.parse(point.timestamp) / 1000);
    times.delete(time);
    result.push(project(time, point)!);
  }
  for (const time of times) {
    const extra = project(time);
    if (extra) result.push(extra);
  }
  return result.sort((a, b) => Date.parse(a.timestamp) - Date.parse(b.timestamp));
}
