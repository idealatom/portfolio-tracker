import { Decimal } from '../domain/decimal.ts';
import { isDecimal } from '../domain/validation.ts';
import type { Account, Instrument, Observation, Position, Quote } from '../domain/types.ts';
import type { StoredPortfolio } from './api.ts';
import { readBoundedText } from './http.ts';
import { fetchCryptoPrices } from './prices.ts';
import { retryAfter, SourceError } from './sources.ts';

export interface BinanceCredentials { ownerId: string; apiKey: string; secret: string }

const base = 'https://api.binance.com';
const encoder = new TextEncoder();
const fiat = new Set('AED ARS AUD BRL CAD CHF CZK EUR GBP HKD JPY MXN NGN NZD PLN RON RUB TRY UAH USD VND ZAR'.split(' '));
const permissionFlags = [
  'enableSpotAndMarginTrading', 'enableMargin', 'enableFutures', 'enableWithdrawals', 'enableInternalTransfer',
  'permitsUniversalTransfer', 'enableVanillaOptions', 'enablePortfolioMarginTrading', 'enableFixApiTrade'
];
const invalid = () => new SourceError('binance_invalid_response');

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw invalid();
  return value as Record<string, unknown>;
}

function rows(value: unknown) {
  if (!Array.isArray(value)) throw invalid();
  return value.map(object);
}

function amount(value: unknown) {
  if (!isDecimal(value)) throw invalid();
  return new Decimal(value);
}

async function request(path: string, transport: typeof fetch, init?: RequestInit): Promise<unknown> {
  let response: Response;
  try {
    response = await transport(base + path, { ...init, redirect: 'error', signal: AbortSignal.timeout(8_000) });
  } catch { throw new SourceError('binance_unavailable'); }
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined);
    if (response.status === 418 || response.status === 429) {
      const retry = retryAfter(response, new Date()) ?? new Date(Date.now() + 3_600_000).toISOString();
      throw new SourceError('binance_rate_limited', retry);
    }
    if ([400, 401, 403].includes(response.status) && init?.headers) throw new SourceError('binance_auth');
    throw new SourceError('binance_unavailable');
  }
  try { return JSON.parse(await readBoundedText(response, 2_000_000)); }
  catch { throw invalid(); }
}

async function signedClient(credentials: BinanceCredentials, transport: typeof fetch) {
  const started = Date.now();
  const { serverTime } = object(await request('/api/v3/time', transport));
  if (typeof serverTime !== 'number' || !Number.isSafeInteger(serverTime) || serverTime <= 0) throw invalid();
  const offset = serverTime - Math.round((started + Date.now()) / 2);
  const key = await crypto.subtle.importKey('raw', encoder.encode(credentials.secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return async (path: string, params: Record<string, string> = {}, method: 'GET' | 'POST' = 'GET') => {
    const query = new URLSearchParams({ ...params, recvWindow: '5000', timestamp: String(Date.now() + offset) }).toString();
    const hmac = await crypto.subtle.sign('HMAC', key, encoder.encode(query));
    const signature = Array.from(new Uint8Array(hmac), byte => byte.toString(16).padStart(2, '0')).join('');
    const payload = query + '&signature=' + signature;
    const headers: Record<string, string> = { 'X-MBX-APIKEY': credentials.apiKey };
    if (method === 'POST') headers['Content-Type'] = 'application/x-www-form-urlencoded';
    return request(method === 'GET' ? path + '?' + payload : path, transport, { method, headers, body: method === 'POST' ? payload : undefined });
  };
}

interface Balance { asset: string; section: string; locked: boolean; quantity: string }

export async function fetchBinanceBalances(credentials: BinanceCredentials, transport: typeof fetch): Promise<Balance[]> {
  const signed = await signedClient(credentials, transport);
  const permissions = object(await signed('/sapi/v1/account/apiRestrictions'));
  if (permissions.enableReading !== true || permissionFlags.some(flag => permissions[flag] !== undefined && permissions[flag] !== false)) {
    throw new SourceError('binance_read_only_required');
  }
  const earn = async (type: 'flexible' | 'locked') => {
    const output: Record<string, unknown>[] = [];
    const ids = new Set<string>();
    let expected: number | undefined;
    for (let current = 1; current <= 100; current++) {
      const page = object(await signed('/sapi/v1/simple-earn/' + type + '/position', { current: String(current), size: '100' }));
      if (typeof page.total !== 'number' || !Number.isSafeInteger(page.total) || page.total < 0 || (expected !== undefined && page.total !== expected)) throw invalid();
      expected = page.total;
      const items = rows(page.rows);
      if (items.length !== Math.min(100, expected - output.length)) throw invalid();
      for (const item of items) {
        const rawId = type === 'locked' ? item.positionId : item.productId;
        const id = typeof rawId === 'number' && Number.isSafeInteger(rawId) ? String(rawId) : rawId;
        if (typeof id !== 'string' || !id || ids.has(id)) throw invalid();
        ids.add(id);
        output.push(item);
      }
      if (output.length === expected) return output;
    }
    throw invalid();
  };
  const responses = await Promise.allSettled([
    signed('/api/v3/account', { omitZeroBalances: 'true' }),
    signed('/sapi/v1/asset/get-funding-asset', { needBtcValuation: 'false' }, 'POST'),
    earn('flexible'), earn('locked')
  ] as const);
  const limited = responses.find(result => result.status === 'rejected' && result.reason instanceof SourceError && result.reason.retryAfter);
  if (limited?.status === 'rejected') throw limited.reason;
  const [spot, funding, flexible, locked] = responses.map(result => {
    if (result.status === 'rejected') throw result.reason;
    return result.value;
  }) as [unknown, unknown, Record<string, unknown>[], Record<string, unknown>[]];
  const balances = new Map<string, Balance>();
  const add = (asset: unknown, section: string, locked: boolean, quantity: InstanceType<typeof Decimal>) => {
    if (typeof asset !== 'string' || !/^[A-Z0-9]{1,32}$/.test(asset)) throw invalid();
    if (quantity.isZero()) return;
    const key = JSON.stringify([section, asset, locked]);
    balances.set(key, { asset, section, locked, quantity: quantity.plus(balances.get(key)?.quantity ?? '0').toFixed() });
  };
  for (const item of flexible) {
    if (typeof item.canRedeem !== 'boolean') throw invalid();
    add(item.asset, 'Simple Earn Flexible', !item.canRedeem, amount(item.totalAmount));
  }
  for (const item of locked) add(item.asset, 'Simple Earn Locked', true, amount(item.amount));
  const earnMirrors = new Set([...balances.values()].map(balance => 'LD' + balance.asset));
  for (const [section, items] of [['Spot', rows(object(spot).balances)], ['Funding', rows(funding)]] as const) {
    const assets = new Set<unknown>();
    for (const item of items) {
      if (assets.has(item.asset)) throw invalid();
      assets.add(item.asset);
      if (section === 'Spot' && item.asset !== 'LDO' && typeof item.asset === 'string' && earnMirrors.has(item.asset)) continue;
      add(item.asset, section, false, amount(item.free));
      add(item.asset, section, true, amount(item.locked));
      if (section === 'Funding') add(item.asset, section, true, amount(item.freeze));
    }
  }
  return [...balances.values()];
}

function instrument(asset: string): Instrument {
  return { id: 'binance:' + asset, assetType: 'crypto', name: asset, symbol: asset, currency: 'USD', quoteUnitFactor: '1',
    provider: 'binance', providerId: asset, exchange: 'Binance', isin: null, chainId: null, contractAddress: null, native: false, iconUrl: null };
}

export async function fetchBinanceQuotes(instruments: Instrument[], transport: typeof fetch, now = new Date()): Promise<Quote[]> {
  if (!instruments.length) return [];
  const anchor = { ...instrument('USDT'), provider: 'defillama', providerId: 'coingecko:tether' };
  const [tickers, anchors] = await Promise.all([
    instruments.some(item => item.symbol !== 'USDT') ? request('/api/v3/ticker/price', transport) : [],
    fetchCryptoPrices([anchor], transport, now)
  ]);
  const usd = anchors.get(anchor.id)?.quote;
  if (!usd || usd.stale) return [];
  const prices = new Map(rows(tickers).map(row => [row.symbol, row.price]));
  return instruments.flatMap(item => {
    const direct = prices.get(item.symbol + 'USDT');
    const inverse = prices.get('USDT' + item.symbol);
    const rate = item.symbol === 'USDT' ? new Decimal(1)
      : isDecimal(direct) && new Decimal(direct).gt(0) ? new Decimal(direct)
      : isDecimal(inverse) && new Decimal(inverse).gt(0) ? new Decimal(1).div(inverse) : null;
    if (!rate) return [];
    return [{ ...usd, id: item.id, instrumentId: item.id, source: item.symbol === 'USDT' ? usd.source : 'Binance / DefiLlama',
      price: rate.times(usd.price).toDecimalPlaces(18).toFixed() }].filter(quote => new Decimal(quote.price).gt(0));
  });
}

export function binanceAccount(state: StoredPortfolio) {
  const linked = state.accounts.filter(account => account.source === 'binance');
  if (linked.length > 1) throw new SourceError('binance_duplicate_account');
  if (linked[0]) return linked[0];
  const overlaps = state.accounts.some(account => !account.archived && account.kind === 'exchange' &&
    (/binance/i.test(account.name) || /(?:^|\.)binance\.com$/i.test(hostOf(account.websiteUrl))));
  if (overlaps) throw new SourceError('binance_duplicate_account');
}

function hostOf(url?: string | null) {
  try { return new URL(url ?? '').hostname; } catch { return ''; }
}

export function applyBinanceBalances(state: StoredPortfolio, ownerId: string, previous: Account | undefined, balances: Balance[], now: string) {
  const accountId = previous?.id ?? crypto.randomUUID();
  const observation: Observation = { id: crypto.randomUUID(), ownerId, accountId, positionId: null, source: 'binance',
    observedAt: now, fetchedAt: now, sourceAge: null, parserVersion: 'binance-v1', totalValueUsd: null, detailComplete: true, precision: 'exact' };
  const account: Account = { id: accountId, ownerId, name: previous?.name ?? 'Binance', websiteUrl: previous?.websiteUrl ?? 'https://www.binance.com/',
    kind: 'exchange', address: null, valuationMode: 'detailed', source: 'binance', totalValueUsd: null, totalObservedAt: now,
    observationId: observation.id, detailComplete: true, stale: false, archived: false, version: (previous?.version ?? 0) + 1 };
  const positions = state.positions.filter(position => position.accountId === accountId && position.source === 'binance');
  const key = (section: string | null, asset: string, locked: boolean) => JSON.stringify([section, asset, locked]);
  const existing = new Map(positions.map(position => [key(position.pool, position.name, Boolean(position.locked)), position]));
  const instruments = new Map<string, Instrument>();
  const updated = new Set<string>();
  for (const balance of balances) {
    const old = existing.get(key(balance.section, balance.asset, balance.locked));
    const market = !fiat.has(balance.asset);
    const token = market ? instrument(balance.asset) : null;
    if (token) instruments.set(token.id, token);
    const next: Position = { id: old?.id ?? crypto.randomUUID(), ownerId, accountId, instrumentId: token?.id ?? null,
      name: balance.asset, assetType: market ? 'crypto' : 'cash', kind: 'standard', direction: 'asset', quantity: balance.quantity,
      valuationMode: market ? 'market' : 'fx', currency: market ? 'USD' : balance.asset, manualUnitPrice: null, manualTotalValue: null,
      chainId: null, protocol: 'Binance', pool: balance.section, observedAt: now, priceObservedAt: null, observationId: observation.id,
      source: 'binance', stale: false, note: '', unlockAt: null, locked: balance.locked, withdrawalRestriction: '', closed: false,
      version: (old?.version ?? 0) + 1 };
    updated.add(next.id);
    if (old) Object.assign(old, next); else state.positions.push(next);
  }
  for (const position of positions) {
    if (!updated.has(position.id) && !position.closed) Object.assign(position, { closed: true, quantity: '0',
      observedAt: now, observationId: observation.id, version: position.version + 1 });
  }
  if (previous) Object.assign(previous, account); else state.accounts.push(account);
  state.observations.push(observation);
  return { observation, instruments: [...instruments.values()] };
}
