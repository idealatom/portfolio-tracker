import { createHmac } from 'node:crypto';
import { Decimal } from '../domain/decimal.ts';
import { isDecimal } from '../domain/validation.ts';
import type { Account, Instrument, Observation, Position, Quote } from '../domain/types.ts';
import type { RefreshProblem } from '../shared/refresh-errors.ts';
import type { Rpc, StoredPortfolio } from './api.ts';
import { readBoundedText } from './http.ts';
import { fetchCryptoPrices } from './prices.ts';
import { retryAfter, SourceError } from './sources.ts';

interface BinanceCredentials { apiKey: string; secret: string }

export function parseBinanceCredentials(value: unknown): BinanceCredentials | null {
  const credentials = value as Partial<BinanceCredentials> | null;
  const valid = (field: unknown): field is string => typeof field === 'string' && /^[A-Za-z0-9_-]{1,256}$/.test(field);
  if (!valid(credentials?.apiKey) || !valid(credentials?.secret)) return null;
  return { apiKey: credentials.apiKey, secret: credentials.secret };
}

export async function withBinanceBackoff<T>(rpc: Rpc, read: () => Promise<T>): Promise<T> {
  const retry = await rpc<string | null>('binance_retry');
  if (retry) throw new SourceError('binance_rate_limited', retry);
  try { return await read(); }
  catch (error) {
    if (error instanceof SourceError && error.code === 'binance_rate_limited' && error.retryAfter) await rpc('binance_retry', { p_retry_after: error.retryAfter });
    throw error;
  }
}

const base = 'https://api.binance.com';
const fiat = new Set('AED ARS AUD BRL CAD CHF COP CZK EUR GBP HKD IDR JPY KZT MXN NGN NZD PLN RON RUB THB TRY UAH USD VND ZAR'.split(' '));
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
  let rateLimit: SourceError | undefined;
  return async (path: string, params: Record<string, string> = {}, method: 'GET' | 'POST' = 'GET') => {
    if (rateLimit) throw rateLimit;
    const query = new URLSearchParams({ ...params, recvWindow: '5000', timestamp: String(Date.now() + offset) }).toString();
    const signature = createHmac('sha256', credentials.secret).update(query).digest('hex');
    const payload = query + '&signature=' + signature;
    const headers: Record<string, string> = { 'X-MBX-APIKEY': credentials.apiKey };
    if (method === 'POST') headers['Content-Type'] = 'application/x-www-form-urlencoded';
    try {
      return await request(method === 'GET' ? path + '?' + payload : path, transport, { method, headers, body: method === 'POST' ? payload : undefined });
    } catch (error) {
      // A request already in flight may finish, but its next page must wait for Binance's backoff.
      if (error instanceof SourceError && error.code === 'binance_rate_limited') rateLimit = error;
      throw error;
    }
  };
}

interface Balance { asset: string; section: string; locked: boolean; quantity: string }
const balanceKey = (section: string | null, asset: string, locked?: boolean) => JSON.stringify([section, asset, Boolean(locked)]);

async function readOnlyClient(credentials: BinanceCredentials, transport: typeof fetch) {
  const signed = await signedClient(credentials, transport);
  const permissions = object(await signed('/sapi/v1/account/apiRestrictions'));
  if (permissions.enableReading !== true || permissionFlags.some(flag => permissions[flag] !== undefined && permissions[flag] !== false)) {
    throw new SourceError('binance_read_only_required');
  }
  return signed;
}

function spotUid(value: unknown) {
  const { uid } = object(value);
  if (typeof uid !== 'number' || !Number.isSafeInteger(uid) || uid <= 0) throw invalid();
  return String(uid);
}

const spotParams = { omitZeroBalances: 'true' };

export async function verifyBinanceCredentials(credentials: BinanceCredentials, transport: typeof fetch) {
  const signed = await readOnlyClient(credentials, transport);
  return spotUid(await signed('/api/v3/account', spotParams));
}

async function fetchBinanceBalances(credentials: BinanceCredentials, uid: string, transport: typeof fetch): Promise<Balance[]> {
  const signed = await readOnlyClient(credentials, transport);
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
    signed('/api/v3/account', spotParams),
    signed('/sapi/v1/asset/get-funding-asset', { needBtcValuation: 'false' }, 'POST'),
    earn('flexible'), earn('locked')
  ] as const);
  const limited = responses.flatMap(result => result.status === 'rejected' && result.reason instanceof SourceError && result.reason.retryAfter
    ? [result.reason] : []).sort((a, b) => Date.parse(b.retryAfter!) - Date.parse(a.retryAfter!))[0];
  if (limited) throw limited;
  const [spot, funding, flexible, locked] = responses.map(result => {
    if (result.status === 'rejected') throw result.reason;
    return result.value;
  }) as [unknown, unknown, Record<string, unknown>[], Record<string, unknown>[]];
  if (spotUid(spot) !== uid) throw new SourceError('binance_identity_changed');
  const balances = new Map<string, Balance>();
  const add = (asset: unknown, section: string, locked: boolean, quantity: InstanceType<typeof Decimal>) => {
    if (typeof asset !== 'string' || !/^[\p{L}\p{M}\p{N}_-]{1,32}$/u.test(asset)) throw invalid();
    if (quantity.isZero()) return;
    const key = balanceKey(section, asset, locked);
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

async function fetchBinanceQuotes(instruments: Instrument[], transport: typeof fetch): Promise<Quote[]> {
  const anchor = { ...instrument('USDT'), provider: 'defillama', providerId: 'coingecko:tether' };
  const usd = (await fetchCryptoPrices([anchor], transport)).get(anchor.id)?.quote;
  if (!usd || usd.stale) throw new SourceError('binance_prices_unavailable');
  const tickers = instruments.some(item => item.symbol !== 'USDT')
    ? rows(await request('/api/v3/ticker/price?symbolStatus=TRADING', transport)) : [];
  const prices = new Map(tickers.map(row => [row.symbol, row.price]));
  return instruments.flatMap(item => {
    if (item.symbol === 'USDT') return [{ ...usd, id: item.id, instrumentId: item.id }];
    const direct = prices.get(item.symbol + 'USDT');
    const inverse = prices.get('USDT' + item.symbol);
    const rate = isDecimal(direct) && new Decimal(direct).gt(0) ? new Decimal(direct)
      : isDecimal(inverse) && new Decimal(inverse).gt(0) ? new Decimal(1).div(inverse) : null;
    if (!rate) return [];
    const price = rate.times(usd.price).toDecimalPlaces(18);
    // The ticker has no timestamp. Record the refresh time so new prices form their own hourly history points.
    return price.gt(0) ? [{ ...usd, id: item.id, instrumentId: item.id, source: 'Binance / DefiLlama', observedAt: usd.fetchedAt, price: price.toFixed() }] : [];
  });
}

export async function refreshBinancePrices(instruments: Instrument[], rpc: Rpc, transport: typeof fetch, errors: RefreshProblem[]) {
  if (!instruments.length) return [];
  let quotes: Quote[] = [];
  try { quotes = await withBinanceBackoff(rpc, () => fetchBinanceQuotes(instruments, transport)); }
  catch (error) {
    if (!(error instanceof SourceError)) throw error;
    errors.push({ source: 'binance', code: 'binance_prices_unavailable', retryAfter: error.retryAfter });
  }
  // New balance rows need their instruments stored even if the price service failed.
  await rpc('store_quotes', { p_instruments: instruments, p_quotes: quotes });
  return quotes;
}

function applyBalances(state: StoredPortfolio, account: Account, balances: Balance[], now: string) {
  const { id: accountId, ownerId } = account;
  const observation: Observation = { id: crypto.randomUUID(), ownerId, accountId, positionId: null, source: 'binance',
    observedAt: now, fetchedAt: now, sourceAge: null, parserVersion: 'binance-v1', totalValueUsd: null, detailComplete: true, precision: 'exact' };
  const positions = state.positions.filter(position => position.accountId === accountId && position.source === 'binance');
  const existing = new Map(positions.map(position => [balanceKey(position.pool, position.name, position.locked), position]));
  const instruments = new Map<string, Instrument>();
  const updated = new Set<string>();
  for (const balance of balances) {
    const old = existing.get(balanceKey(balance.section, balance.asset, balance.locked));
    const market = !fiat.has(balance.asset);
    const token = market ? state.instruments.find(row => row.provider === 'binance' && row.providerId === balance.asset)
      ?? instrument(balance.asset) : null;
    if (token) instruments.set(token.id, token);
    const next: Position = { id: old?.id ?? crypto.randomUUID(), ownerId, accountId, instrumentId: token?.id ?? null,
      name: balance.asset, assetType: market ? 'crypto' : 'cash', kind: 'standard', direction: 'asset', quantity: balance.quantity,
      valuationMode: market ? 'market' : 'fx', currency: market ? 'USD' : balance.asset, manualUnitPrice: null, manualTotalValue: null,
      chainId: null, protocol: null, pool: balance.section, observedAt: now, priceObservedAt: null, observationId: observation.id,
      source: 'binance', stale: false, note: '', unlockAt: null, locked: balance.locked, withdrawalRestriction: '', closed: false,
      version: (old?.version ?? 0) + 1 };
    updated.add(next.id);
    if (old) Object.assign(old, next); else state.positions.push(next);
  }
  for (const position of positions) {
    if (!updated.has(position.id) && !position.closed) Object.assign(position, { closed: true, quantity: '0',
      observedAt: now, observationId: observation.id, version: position.version + 1 });
  }
  Object.assign(account, { totalObservedAt: now, observationId: observation.id, detailComplete: true, stale: false, version: account.version + 1 });
  state.observations.push(observation);
  return { observation, instruments: [...instruments.values()] };
}

export async function refreshBinanceAccount(account: Account, state: StoredPortfolio, rpc: Rpc, transport: typeof fetch, manual: boolean, errors: RefreshProblem[]) {
  const current = state.accounts.find(row => row.id === account.id && row.version === account.version);
  if (!current) {
    errors.push({ source: 'binance', accountId: account.id, code: 'binance_account_changed' });
    return;
  }
  const claim = await rpc<{ status: 'missing' | 'cooldown' | 'backoff'; retryAfter?: string } | { status: 'ready'; uid: string; apiKey: string; secret: string }>(
    'claim_binance_refresh', { p_owner_id: account.ownerId, p_account_id: account.id, p_manual: manual }
  );
  if (claim.status !== 'ready') {
    if (claim.status === 'missing' || manual) errors.push({ source: 'binance', accountId: account.id,
      code: claim.status === 'missing' ? 'binance_not_configured' : claim.status === 'backoff' ? 'binance_rate_limited' : 'binance_cooldown',
      retryAfter: claim.retryAfter });
    return;
  }
  let balances: Balance[];
  try { balances = await withBinanceBackoff(rpc, () => fetchBinanceBalances(claim, claim.uid, transport)); }
  catch (error) {
    if (!(error instanceof SourceError)) throw error;
    errors.push({ source: 'binance', accountId: account.id, code: error.code, retryAfter: error.retryAfter });
    return;
  }

  const { observation, instruments } = applyBalances(state, current, balances, new Date().toISOString());
  const quotes = await refreshBinancePrices(instruments, rpc, transport, errors);
  const existing = new Set(state.instruments.map(row => row.id));
  state.instruments.push(...instruments.filter(row => !existing.has(row.id)));
  const savedQuotes = new Map(state.quotes.map(row => [row.id, row]));
  for (const quote of quotes) {
    const previous = savedQuotes.get(quote.id);
    if (!previous || Date.parse(quote.observedAt) >= Date.parse(previous.observedAt)) savedQuotes.set(quote.id, quote);
  }
  state.quotes = [...savedQuotes.values()];
  return observation;
}
