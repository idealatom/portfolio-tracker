import { Decimal } from './decimal.ts';
import type { Snapshot, ValuedItem } from './types.ts';

export const layerNames = {
  crypto: 'Crypto', stable: 'Stablecoins', equity: 'Stocks & funds', cash: 'Cash & deposits', other: 'Other assets'
} as const;
export type Layer = keyof typeof layerNames;
export const layers = Object.keys(layerNames) as Layer[];
export type LayerValues = Record<Layer, string | null>;
export interface LayerHolding {
  key: string;
  instrument: string | null;
  name: string;
  layer: Layer;
  valueUsd: string | null;
  quantity: string | null;
  priceUsd: string | null;
  /** An itemized position that counts directly toward net worth. */
  direct: boolean;
  stale: boolean;
}

const stableCoinIds = new Set(('usd-coin tether tether-usdt0 dai usds ethena-usde first-digital-usd paypal-usd true-usd paxos-standard gemini-dollar binance-usd frax frax-usd liquity-usd liquity-bold gho crvusd dola-usd usual-usd usd1-wlfi ripple-usd global-dollar usdtb agora-dollar euro-coin stasis-eurs angle-protocol tether-eurt').split(' '));
const stableContracts = new Set([
  'erc20:1:0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48', 'erc20:1:0xdac17f958d2ee523a2206206994597c13d831ec7',
  'erc20:1:0x6b175474e89094c44da98b954eedeac495271d0f', 'erc20:1:0x4c9edd5852cd905f086c759e8383e09bff1e68b3',
  'erc20:56:0x55d398326f99059ff775485246999027b3197955', // Binance-Peg USDT
  'erc20:42161:0xaf88d065e77c8cc2239327c5edb3a432268e5831', 'erc20:42161:0xfd086bc7cd5c481dcc9c85ebe478a1c0b69fcbb9',
  'erc20:8453:0x833589fcd6edb6e08f4c7c32d4f71b54bda02913', 'erc20:137:0x3c499c542cef5e3811e1192ce70d8cc03d5c3359'
]);
const exchangeStables = new Set('USDC USDT USDT0 DAI USDS USDE FDUSD PYUSD TUSD USDP GUSD BUSD USDBC FRAX FRXUSD LUSD BOLD GHO CRVUSD DOLA USD0 USD1 RLUSD USDG USDTB AUSD USDF FEUSD USDHL USDXL EURC EURE EURS EURCV EURA'.split(' '));

export function isStablecoinIdentity(key: string | null | undefined) {
  if (!key) return false;
  if (stableContracts.has(key.toLowerCase())) return true;
  const coin = /^crypto:(?:coingecko:|defillama:coingecko:)(.+)$/.exec(key);
  if (coin) return stableCoinIds.has(coin[1]);
  return key.startsWith('crypto:binance:') && exchangeStables.has(key.slice('crypto:binance:'.length));
}

function itemLayer(item: ValuedItem): Layer {
  if (item.assetType === 'crypto') return isStablecoinIdentity(item.instrumentKey ?? item.layerInstrumentKey) ? 'stable' : 'crypto';
  if (item.assetType === 'equity' || item.assetType === 'fund') return 'equity';
  return item.assetType === 'cash' ? 'cash' : 'other';
}

export function layerHoldings(items: ValuedItem[]): LayerHolding[] {
  return items.filter(item => item.includedInAllocation).map(item => ({
    key: item.key, instrument: item.instrumentKey ?? item.layerInstrumentKey ?? (item.assetType === 'cash' ? 'cash:' + item.currency : null),
    name: item.instrumentKey || item.assetType !== 'cash' ? item.name : item.currency,
    layer: itemLayer(item), valueUsd: item.valueUsd,
    quantity: item.quantity === null ? null : new Decimal(item.quantity).times(item.direction === 'liability' ? -1 : 1).toFixed(),
    priceUsd: item.unitPrice == null || item.fxRate == null || item.quoteUnitFactor == null ? null
      : new Decimal(item.unitPrice).times(item.fxRate).times(item.quoteUnitFactor).toFixed(),
    direct: item.kind === 'position' && item.includedInTotal, stale: item.stale
  }));
}

function emptyValues(): LayerValues {
  return { crypto: '0', stable: '0', equity: '0', cash: '0', other: '0' };
}
export function layerValues(holdings: LayerHolding[], valuedOnly = false): LayerValues {
  const values = emptyValues();
  for (const row of holdings) {
    if (valuedOnly && row.valueUsd === null) continue;
    const value = values[row.layer];
    values[row.layer] = value === null || row.valueUsd === null ? null : new Decimal(value).plus(row.valueUsd).toFixed();
  }
  return values;
}

function categoryLayers(point: Snapshot, combineCrypto: boolean, valuedOnly: boolean): LayerValues | undefined {
  if (!point.summaries) return undefined;
  const values = emptyValues();
  for (const group of point.summaries.categories) {
    const crypto = group.key === 'crypto' || group.key === 'unallocated';
    if (crypto && !combineCrypto) {
      values.stable = values.crypto = null;
      continue;
    }
    const key = crypto ? 'crypto' : ['equity', 'fund'].includes(group.key) ? 'equity' : ['cash', 'deposits'].includes(group.key) ? 'cash' : 'other';
    if (values[key] !== null) values[key] = !valuedOnly && group.missingCount ? null : new Decimal(values[key]).plus(group.valueUsd).toFixed();
  }
  return values;
}

export function snapshotLayers(point: Snapshot): LayerValues | undefined {
  if (point.layers) return point.layers;
  if (point.detailed && (point.items.length || !point.totalCount)) return layerValues(layerHoldings(point.items));
  return categoryLayers(point, false, false);
}

/** Keep one consistent band across the legacy history when both crypto layers are enabled. */
export function chartLayerValues(point: Snapshot, selected: Layer[], split?: LayerValues) {
  const bothCrypto = selected.includes('crypto') && selected.includes('stable');
  const legacyCrypto = !point.layers && !!point.summaries?.categories.some(group => group.key === 'crypto' || group.key === 'unallocated');
  const combined = bothCrypto && legacyCrypto;
  const values = combined ? categoryLayers(point, true, true)
    : split ?? point.layers ?? (point.items.length ? snapshotLayers(point) : categoryLayers(point, false, true));
  const subtotal = selectedValue(values, selected);
  const splitUnavailable = legacyCrypto && !combined
    && selected.some(layer => (layer === 'crypto' || layer === 'stable') && values?.[layer] == null);
  return { values, subtotal, combined, splitUnavailable };
}

export function selectedValue(values: LayerValues | undefined, selected: Layer[]) {
  let sum = new Decimal(0);
  for (const key of selected) {
    if (values?.[key] == null) return null;
    sum = sum.plus(values[key]);
  }
  return sum.toFixed();
}

type ChartLayerSample = Pick<ReturnType<typeof chartLayerValues>, 'values' | 'combined'> & { timestamp: string };

// Include all priced layers in the scale, even when the user hides the debt or all assets.
export function layerExtent(samples: ChartLayerSample[]) {
  let low = 0, high = 0;
  for (const { values } of samples) {
    if (!values) continue;
    let positive = 0, negative = 0;
    for (const layer of layers) {
      const amount = Number(values[layer]);
      if (amount > 0) positive += amount;
      else negative += amount;
    }
    low = Math.min(low, negative);
    high = Math.max(high, positive);
  }
  return { low, high };
}

/** Use the untrimmed values for coverage, and the priced portion for the amount. */
export function layerSelection(values: LayerValues | undefined, selected: Layer[], coverage = values) {
  const known = selected.filter(layer => values?.[layer] != null);
  return {
    amount: known.length || !selected.length ? selectedValue(values, known) : null,
    incomplete: selected.some(layer => coverage?.[layer] == null || values?.[layer] == null)
  };
}

const quietFirst: Layer[] = ['cash', 'stable', 'equity', 'other', 'crypto'];

/** Order by mean absolute USD change between comparable observations, independently of the filters. */
export function chartLayerOrder(samples: ChartLayerSample[]): Layer[] {
  const volatility = new Map(quietFirst.map(layer => {
    let total = 0, count = 0;
    for (let i = 1; i < samples.length; i++) {
      const before = samples[i - 1], after = samples[i];
      const start = before.values?.[layer], end = after.values?.[layer];
      if (start == null || end == null || Date.parse(after.timestamp) - Date.parse(before.timestamp) > historyGapMs) continue;
      if ((layer === 'stable' || layer === 'crypto') && before.combined !== after.combined) continue;
      if (layer === 'stable' && before.combined) continue;
      total += Math.abs(Number(end) - Number(start));
      count++;
    }
    return [layer, count ? total / count : 0] as const;
  }));
  return [...quietFirst].sort((a, b) => volatility.get(a)! - volatility.get(b)!);
}

export type ChartLayer = Layer | 'combinedCrypto';

/** Keep isolated observations visible without shifting the surrounding bands. */
export function chartLayerStack(samples: ChartLayerSample[], layerOrder: Layer[]) {
  const times = samples.map(sample => Date.parse(sample.timestamp));
  const order: ChartLayer[] = layerOrder.flatMap(layer =>
    layer === 'crypto' && samples.some(sample => sample.combined) ? ['combinedCrypto', layer] : [layer]);
  const raw = samples.map(sample => order.map(layer => {
    if (layer === 'combinedCrypto') return sample.combined ? sample.values?.crypto ?? null : null;
    if (sample.combined && (layer === 'crypto' || layer === 'stable')) return null;
    return sample.values?.[layer] ?? null;
  }));
  const markers = order.map(() => [] as [string, number][]);
  const rows = raw.map((values, index) => {
    const amounts = values.map((value, layer) => {
      if (value === null) return null;
      const connected = [index - 1, index + 1].some(neighbor =>
        raw[neighbor]?.[layer] != null && Math.abs(times[neighbor] - times[index]) <= historyGapMs);
      return connected || Number(value) === 0 ? Number(value) : null;
    });
    values.forEach((value, layer) => {
      if (value === null || amounts[layer] !== null) return;
      const amount = Number(value);
      // Match the area stack's positive and negative baselines.
      const base = values.slice(0, layer).reduce<number>((sum, lower) =>
        lower !== null && Math.sign(Number(lower)) === Math.sign(amount) ? sum + Number(lower) : sum, 0);
      markers[layer].push([samples[index].timestamp, base + amount]);
    });
    return amounts;
  });
  return { order, markers, rows: rows.flatMap((values, index) => {
    const row = { timestamp: samples[index].timestamp, values };
    if (!index) return [row];
    const previous = rows[index - 1];
    const coverageChanged = values.some((value, layer) => (value === null) !== (previous[layer] === null)
      && (value ?? previous[layer]) !== 0);
    if (times[index] > times[index - 1] && (times[index] - times[index - 1] > historyGapMs || coverageChanged)) {
      return [{ timestamp: new Date(times[index] - 1).toISOString(), values: order.map(() => null) }, row];
    }
    return [row];
  }) };
}

export interface Movement {
  change: string;
  price: string;
  quantity: string;
  residual: string;
}
function zero(): Movement {
  return { change: '0', price: '0', quantity: '0', residual: '0' };
}
function add(target: Movement, delta: Movement) {
  for (const field of ['change', 'price', 'quantity', 'residual'] as const)
    target[field] = new Decimal(target[field]).plus(delta[field]).toFixed();
}
export interface LayerMovement extends Movement {
  layer: Layer;
  available: boolean;
  incomplete: boolean;
  hasComparableInterval: boolean;
  instruments: (Movement & { id: string; name: string })[];
}
export interface Attribution {
  groups: LayerMovement[];
  /** A position moved between layers. Its change of category is not a price move. */
  reclassifications: Record<string, { from: Layer; to: Layer; count: number }[]>;
  /** Recovered summaries of older detailed observations, keyed by immutable snapshot ID. */
  recovered: Record<string, LayerValues>;
  /** Valued portion of each layer when one or more holdings have no valuation. */
  valued: Record<string, LayerValues>;
}

export const historyGapMs = 36 * 3_600_000;
/** Price the existing units first, then the quantity change at the closing USD price. */
function holdingMovement(left: LayerHolding | undefined, right: LayerHolding | undefined, confirmedBoundary: boolean): Movement {
  const row = (right ?? left)!;
  const change = new Decimal(right?.valueUsd ?? 0).minus(left?.valueUsd ?? 0);
  let price = new Decimal(0), quantity = new Decimal(0);
  if (left && right && left.instrument === right.instrument && left.priceUsd !== null && right.priceUsd !== null && left.quantity !== null && right.quantity !== null) {
    price = new Decimal(left.quantity).times(new Decimal(right.priceUsd).minus(left.priceUsd));
    quantity = new Decimal(right.quantity).minus(left.quantity).times(right.priceUsd);
  } else if (confirmedBoundary && row.direct && row.quantity !== null && row.priceUsd !== null) {
    quantity = new Decimal(row.quantity).times(row.priceUsd).times(right ? 1 : -1);
  }
  return { change: change.toFixed(), price: price.toFixed(), quantity: quantity.toFixed(), residual: change.minus(price).minus(quantity).toFixed() };
}

export function attributeHistory(points: Snapshot[]): Attribution {
  const reclassifications: Attribution['reclassifications'] = {};
  const recovered: Record<string, LayerValues> = {};
  const valued: Record<string, LayerValues> = {};
  const observations = [...points].sort((a, b) => Date.parse(a.timestamp) - Date.parse(b.timestamp)).map(point => {
    let reclassified = false;
    const basis = point.layerHoldings?.map(row => {
      if (row.layer !== 'crypto' || !isStablecoinIdentity(row.instrument)) return row;
      reclassified = true;
      return { ...row, layer: 'stable' as const };
    }) ?? (point.detailed && (point.items.length || !point.totalCount) ? layerHoldings(point.items) : undefined);
    const values = reclassified && basis ? layerValues(basis) : snapshotLayers(point);
    if ((reclassified || !point.layers && point.detailed && basis) && values) recovered[point.id] = values;
    if (basis && values && layers.some(layer => values[layer] === null)) valued[point.id] = layerValues(basis, true);
    return { point, values, rows: basis && new Map(basis.map(row => [row.key, row])) };
  });
  const groups = layers.map(layer => {
    const start = observations[0]?.values?.[layer], end = observations.at(-1)?.values?.[layer];
    const available = points.length >= 2 && start != null && end != null;
    return { ...zero(), layer, available, incomplete: false, hasComparableInterval: false,
      change: available ? new Decimal(end).minus(start).toFixed() : '0',
      instruments: new Map<string, Movement & { id: string; name: string }>() };
  });
  for (let i = 1; i < observations.length; i++) {
    const a = observations[i - 1], b = observations[i];
    const keys = a.rows && b.rows ? new Set([...a.rows.keys(), ...b.rows.keys()]) : null;
    const withinGap = Date.parse(b.point.timestamp) - Date.parse(a.point.timestamp) <= historyGapMs;
    if (withinGap && keys) {
      for (const key of keys) {
        const from = a.rows!.get(key)?.layer, to = b.rows!.get(key)?.layer;
        if (!from || !to || from === to) continue;
        const events = reclassifications[b.point.timestamp] ??= [];
        const event = events.find(entry => entry.from === from && entry.to === to);
        if (event) event.count++;
        else events.push({ from, to, count: 1 });
      }
    }
    for (const group of groups) {
      if (!keys || !withinGap || a.values?.[group.layer] == null || b.values?.[group.layer] == null) {
        group.incomplete = true;
        continue;
      }
      group.hasComparableInterval = true;
      for (const key of keys) {
        const before = a.rows!.get(key), after = b.rows!.get(key);
        const left = before?.layer === group.layer ? before : undefined;
        const right = after?.layer === group.layer ? after : undefined;
        const row = right ?? left;
        if (!row) continue;
        const confirmedBoundary = (!before || !after) && a.point.quality !== 'partial' && b.point.quality !== 'partial' && b.point.reason !== 'mode_change';
        const movement = holdingMovement(left, right, confirmedBoundary);
        group.price = new Decimal(group.price).plus(movement.price).toFixed();
        group.quantity = new Decimal(group.quantity).plus(movement.quantity).toFixed();
        const id = row.instrument ?? key;
        const instrument = group.instruments.get(id) ?? { ...zero(), id, name: row.name };
        add(instrument, movement);
        group.instruments.set(id, instrument);
      }
    }
  }
  return { recovered, valued, reclassifications, groups: groups.map(group => ({ ...group,
    residual: new Decimal(group.change).minus(group.price).minus(group.quantity).toFixed(),
    instruments: [...group.instruments.values()].sort((a, b) =>
      new Decimal(b.price).abs().cmp(new Decimal(a.price).abs()) || new Decimal(b.change).abs().cmp(new Decimal(a.change).abs())) })) };
}
