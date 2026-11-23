import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from 'node:crypto';
import { Decimal, isDecimal, isIsoDay, isYahooListing, mergeQuotes, newObservation, newPosition, quoteIndex, yahooSymbolPattern } from '../domain/index.ts';
import type { Account, Instrument, PortfolioData, Quote } from '../domain/types.ts';
import { ownItIconOrigin, safeIconUrl } from '../shared/icon-origins.ts';
import type { RefreshProblem } from '../shared/refresh-errors.ts';
import type { Database } from './database.ts';
import { fetchJson, jsonObject, SourceError, sourceProblem, withBudget } from './http.ts';
import { fetchFx } from './prices.ts';
import { fetchStock, stockQuoteForPortfolio } from './stocks.ts';
import type { SyncContext, SyncOutcome } from './types.ts';

const source = 'romanson';
const origin = 'https://romansoninvest.com';
const api = origin + '/ipo/api';
const invalid = () => new SourceError('romanson_invalid_response');
const object = (value: unknown) => jsonObject(value, source);
type Doc = ReturnType<typeof object>;
interface Credentials { login: string; password: string }
interface Balance {
  id: string;
  name: string;
  investedUsd: string;
  unlockAt: string | null;
  iconUrl?: string;
  /** `unitPriceUsd` is null for a listed deal that Romanson has no current price for. */
  terms?: { entryPrice: string; feePercent: string; profitFeePercent: string; unitPriceUsd: string | null };
  listing?: { symbol: string; currency: string };
}

export function parseRomansonCredentials(value: unknown): Credentials | undefined {
  if (!value || typeof value !== 'object') return;
  const { login, password } = value as Partial<Credentials>;
  if (typeof login !== 'string' || !login.trim() || login.trim().length > 128
      || typeof password !== 'string' || !password || password.length > 256) return;
  return { login: login.trim(), password };
}

/** Per-record encryption keeps passwords out of exports and unreadable in a database dump alone. */
export function sealRomansonPassword(password: string, portfolioPassword: string, accountId: string): string {
  const salt = randomBytes(16);
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', scryptSync(portfolioPassword, salt, 32), iv);
  cipher.setAAD(Buffer.from(accountId));
  const encrypted = Buffer.concat([cipher.update(password, 'utf8'), cipher.final()]);
  return Buffer.concat([salt, iv, cipher.getAuthTag(), encrypted]).toString('base64');
}

function openPassword(ciphertext: string, portfolioPassword: string, accountId: string): string {
  try {
    const data = Buffer.from(ciphertext, 'base64');
    const decipher = createDecipheriv('aes-256-gcm', scryptSync(portfolioPassword, data.subarray(0, 16), 32), data.subarray(16, 28));
    decipher.setAAD(Buffer.from(accountId));
    decipher.setAuthTag(data.subarray(28, 44));
    return Buffer.concat([decipher.update(data.subarray(44)), decipher.final()]).toString('utf8');
  } catch {
    throw new SourceError('romanson_not_configured');
  }
}

function documents(value: unknown): Map<string, Doc> {
  if (!Array.isArray(value)) throw invalid();
  const result = new Map<string, Doc>();
  for (const row of value) {
    if (!Array.isArray(row) || row.length !== 2 || typeof row[0] !== 'string' || !row[0] || row[0].length > 300 || result.has(row[0])) throw invalid();
    result.set(row[0], object(row[1]));
  }
  return result;
}

function amount(value: unknown) {
  if (value == null || value === '') return null;
  const text = typeof value === 'number' ? new Decimal(value).toFixed() : value;
  if (!isDecimal(text)) throw invalid();
  return new Decimal(text);
}

function list(value: unknown): string[] {
  if (!Array.isArray(value) || value.some(item => typeof item !== 'string')) throw invalid();
  return value;
}

/** Bring linked-wallet rows up to date the way the site does on page open, without saving to Romanson. */
function applyAllocations(positions: Map<string, Doc>, deals: Map<string, Doc>, allocations: Map<string, Doc>, wallets: Set<string>, ignored: Set<string>) {
  const manualDeals = new Set([...positions].filter(([id, row]) => !id.startsWith('_') && !row.wallet).map(([, row]) => row.dealId));
  for (const [dealId, doc] of allocations) {
    if (!deals.has(dealId)) continue;
    if (!Array.isArray(doc.rows)) throw invalid();
    for (const row of doc.rows) {
      if (!Array.isArray(row) || typeof row[0] !== 'string') throw invalid();
      if (!wallets.has(row[0])) continue;
      const id = `w-${row[0]}-${dealId}`, saved = positions.get(id);
      if (ignored.has(id) || (!saved && manualDeals.has(dealId))) continue;
      const invested = amount(row[3]);
      if (!invested || typeof row[6] !== 'string') throw invalid();
      const previous = saved?.onchain == null ? {} : object(saved.onchain);
      const approved = amount(row[5]);
      const refund = row[6] === 'hidden' ? amount(previous.refund) ?? new Decimal(0)
        : Decimal.max(0, invested.minus(approved ?? invested));
      // Preserve a user's manual corrections, including corrections to imported rows.
      const keep = (field: 'invested' | 'refund', next: InstanceType<typeof Decimal>) => {
        const stored = amount(saved?.[field]) ?? new Decimal(0);
        const prior = amount(previous[field]) ?? new Decimal(0);
        return !saved || stored.eq(prior) ? next.toFixed() : stored.toFixed();
      };
      positions.set(id, { ...saved, dealId, invested: keep('invested', invested), refund: keep('refund', refund) });
    }
  }
}

const fxFields: Record<string, string> = { CNY: 'fxNow', HKD: 'fxHkd', INR: 'fxInr' };

function unlockAt(listingDate: string | undefined, months: unknown) {
  if (!listingDate || typeof months !== 'number' || !Number.isSafeInteger(months) || months < 0) return null;
  const date = new Date(`${listingDate}T00:00:00Z`);
  const day = date.getUTCDate();
  date.setUTCMonth(date.getUTCMonth() + months + 1, 0);
  date.setUTCDate(Math.min(day, date.getUTCDate()));
  return Number.isFinite(date.getTime()) ? date.toISOString() : null;
}

function activeBalances(positions: Map<string, Doc>, deals: Map<string, Doc>, market: Doc, today: string): Balance[] {
  const balances: Balance[] = [];
  for (const [id, row] of positions) {
    // The active filter from “Мои инвестиции”, the row's own fields first: a finished row needs no deal.
    // The tracker applies its own position fees.
    if (id.startsWith('_') || row.receivedDate || amount(row.exitPriceOverride) !== null) continue;
    // An active row without its deal cannot be valued, and dropping it would hide the money.
    const deal = typeof row.dealId === 'string' ? deals.get(row.dealId) : undefined;
    if (!deal) throw invalid();
    if (deal.phase === 'refunded' || amount(deal.exitPrice) !== null) continue;
    if (typeof deal.name !== 'string' || !deal.name.trim() || deal.name.length > 200) throw invalid();
    const invested = amount(row.invested);
    if (!invested) throw invalid();
    const net = Decimal.max(0, invested.minus(amount(row.refund) ?? 0));
    if (net.isZero()) continue;
    const fee = amount(deal.flatFeePct) ?? new Decimal(0), carry = amount(deal.carryPct) ?? new Decimal(0);
    if (fee.gt(100) || carry.gt(100)) throw invalid();
    const listingDate = isIsoDay(deal.listingDate) ? deal.listingDate : undefined;
    const balance: Balance = { id, name: deal.name.trim(), investedUsd: net.toFixed(), unlockAt: unlockAt(listingDate, deal.lockupMonths) };
    const currency = typeof deal.currency === 'string' ? deal.currency : '';
    const entryOverride = amount(row.entryPriceOverride);
    const entry = entryOverride ?? amount(deal.entryPrice);
    const fxEntry = currency === 'USD' || (entryOverride && row.pxCcy === 'USD') ? new Decimal(1) : amount(deal.fxEntry);
    if (entry?.gt(0) && fxEntry?.gt(0)) {
      const entryUsd = entry.div(fxEntry).toSignificantDigits(16);
      const listed = listingDate !== undefined && listingDate <= today;
      const symbol = typeof deal.yahooSymbol === 'string' ? deal.yahooSymbol.trim().toUpperCase() : '';
      if (listed && currency && yahooSymbolPattern.test(symbol)) balance.listing = { symbol, currency };
      const current = amount(deal.currentPrice);
      const fxNow = currency === 'USD' ? new Decimal(1) : Object.hasOwn(fxFields, currency) ? amount(market[fxFields[currency]]) : null;
      // Before listing a share is worth its entry price; after it, only a current price says what it is worth.
      const unitPrice = !listed ? entryUsd : current?.gt(0) && fxNow?.gt(0) ? current.div(fxNow).toSignificantDigits(16) : null;
      // Commissions count from listing, so until then a position is worth exactly what was invested, priced or not.
      balance.terms = { entryPrice: entryUsd.toFixed(), feePercent: listed ? fee.toFixed() : '0', profitFeePercent: listed ? carry.toFixed() : '0',
        unitPriceUsd: unitPrice?.toFixed() ?? null };
    }
    balances.push(balance);
  }
  return balances;
}

/** A company's IPO, pre-IPO and secondary rounds can use the same mark. */
const companyName = (name: string) => name.trim().toLowerCase().replace(/ \((add|ipo|secondary)\)$/, '').replace(/ (pre-ipo|ipo)$/, '');

async function addOwnItIcons(balances: Balance[], transport: typeof fetch) {
  if (!balances.length) return;
  try {
    const catalog = object(await fetchJson(transport, 'https://api.ownitmarkets.com/ui/opportunities?status=ALL&limit=100', {
      source: 'ownit', maxBytes: 2 * 1024 * 1024, timeoutMs: 5_000
    }));
    if (!Array.isArray(catalog.items)) return;
    const icons = new Map<string, string | null>();
    for (const record of catalog.items) {
      const { name, content } = record ?? {};
      const path = content?.image?.src;
      if (typeof name !== 'string' || typeof path !== 'string' || !path.startsWith('/images/')) continue;
      const url = safeIconUrl(ownItIconOrigin + path);
      if (!url) continue;
      const key = companyName(name);
      icons.set(key, !icons.has(key) || icons.get(key) === url ? url : null);
    }
    for (const balance of balances) {
      const iconUrl = icons.get(companyName(balance.name));
      if (iconUrl) balance.iconUrl = iconUrl;
    }
  } catch (error) {
    // Logos are display metadata; their catalog cannot change a position's balance.
    if (!(error instanceof SourceError)) throw error;
  }
}

/** Sign in through the site's ordinary login and read the JSON used by its investment page. */
export async function fetchRomansonBalances(credentials: Credentials, transport: typeof fetch) {
  const request = withBudget(transport, 25_000);
  let cookie = '';
  const signIn: typeof fetch = async (url, init) => {
    const response = await request(url, init);
    cookie = response.headers.getSetCookie().map(header => header.split(';', 1)[0]).join('; ');
    return response;
  };
  const login = object(await fetchJson(signIn, api + '/auth', {
    source, maxBytes: 8192,
    status: status => status === 403 ? 'romanson_sign_in_refused' : [400, 401].includes(status) ? 'romanson_auth' : undefined,
    init: {
      method: 'POST', headers: { 'content-type': 'application/json', origin }, body: JSON.stringify({ action: 'login', ...credentials })
    }
  }));
  const user = object(login.user);
  if (typeof user.login !== 'string' || !user.login.trim() || user.login.length > 128 || !cookie) throw invalid();

  const get = (params: Record<string, string>) => fetchJson(request, api + '/db?' + new URLSearchParams(params), {
    source, maxBytes: 4 * 1024 * 1024,
    status: status => [401, 403].includes(status) ? 'romanson_positions_denied' : undefined,
    init: { headers: { cookie }, cache: 'no-store' }
  });
  const [portfolio, catalog] = await Promise.all([
    get({ col: 'positions' }), get({ watch: 'deals,meta/market', since: '{}' })
  ]);
  const positions = documents(object(portfolio).docs);
  const catalogData = object(object(catalog).out);
  const deals = documents(catalogData.deals);
  const meta = positions.get('_wallets');
  if (meta) {
    const wallets = new Set(list(meta.wallets));
    if (wallets.size) {
      const allocations = documents(object(await get({ col: 'alloc' })).docs);
      if (!allocations.size) throw invalid();
      applyAllocations(positions, deals, allocations, wallets, new Set(list(meta.ignored ?? [])));
    }
  }
  const balances = activeBalances(positions, deals, object(catalogData['meta/market']), new Date().toISOString().slice(0, 10));
  await addOwnItIcons(balances, transport);
  return { login: user.login, balances };
}

/**
 * Reuse the portfolio's verified listing and price; seed new listings through the standard quote provider. A listing
 * links only once the provider confirms it, so a provider problem leaves that position at Romanson's price and is
 * reported with its ticker instead of stopping the account's sync.
 */
async function linkListings(balances: Balance[], state: PortfolioData, rpc: Database, transport: typeof fetch, problems: RefreshProblem[]) {
  const requested = new Map(balances.flatMap(({ listing }) => listing ? [[listing.symbol, listing.currency] as const] : []));
  const linked = new Map<string, Instrument>();
  if (!requested.size) return linked;
  const lookup = quoteIndex(state.quotes);
  const existing = new Map(state.instruments.filter(isYahooListing).map(instrument => [instrument.symbol, instrument]));
  const missingQuotes = [...requested.keys()].flatMap(symbol => {
    const instrument = existing.get(symbol);
    return instrument && !lookup.market(instrument.id) ? [instrument.id] : [];
  });
  if (missingQuotes.length) state.quotes = mergeQuotes(state.quotes, await rpc<Quote[]>('get_instrument_quotes', { p_instrument_ids: missingQuotes }));
  const prices = quoteIndex(state.quotes);
  const request = withBudget(transport, 12_000);
  const fetched = await Promise.all([...requested].map(async ([symbol, currency]) => {
    const old = existing.get(symbol);
    let result: ReturnType<typeof stockQuoteForPortfolio> | undefined;
    if (!old || !prices.market(old.id)) {
      try {
        const live = await fetchStock(symbol, request);
        if (old) live.instrument.id = live.quote.id = live.quote.instrumentId = old.id;
        result = stockQuoteForPortfolio(live, state);
      } catch (error) {
        if (!(error instanceof SourceError)) throw error;
        // A ticker the provider does not carry is the listing's lasting state, not news on every sync.
        if (error.code !== 'stock_not_found') problems.push(sourceProblem('equity', error, 'stock_unavailable', { symbol }));
        // A listing linked before stays linked; the shared quote refresh prices it.
        if (!old) return;
      }
    }
    const instrument = result?.instrument ?? old!;
    if (instrument.assetType !== 'equity' || instrument.currency !== currency) {
      problems.push({ source: 'equity', code: 'stock_listing_mismatch', symbol });
      return;
    }
    linked.set(symbol, instrument);
    return result;
  }));
  const stock = fetched.filter(result => result !== undefined);
  const currencies = [...new Set([...linked.values()].map(instrument => instrument.currency))]
    .filter(currency => currency !== 'USD' && !prices.fx(currency));
  let fx: Quote[] = [];
  try {
    if (currencies.length) fx = await fetchFx(currencies, request);
  } catch (error) {
    if (!(error instanceof SourceError)) throw error;
  }
  // The shared FX refresh fills a missing rate later; until then the linked shares show no value.
  if (fx.length < currencies.length) problems.push({ source: 'fx', code: 'fx_unavailable' });
  if (stock.length || fx.length) {
    await rpc('store_quotes', { p_instruments: stock.map(row => row.instrument), p_quotes: [...stock.map(row => row.quote), ...fx] });
    state.quotes = mergeQuotes(state.quotes, [...fx, ...stock.map(row => row.quote)]);
    state.instruments.push(...stock.filter(row => !existing.has(row.instrument.symbol)).map(row => row.instrument));
  }
  return linked;
}

export async function applyRomansonBalances(state: PortfolioData, account: Account, balances: Balance[], now: string, rpc: Database,
  transport: typeof fetch, problems: RefreshProblem[]) {
  const listings = await linkListings(balances, state, rpc, transport, problems);
  const { id: accountId, ownerId } = account;
  const observation = newObservation({ id: crypto.randomUUID(), ownerId, accountId, source, observedAt: now, fetchedAt: now,
    parserVersion: 'romanson-v2', detailComplete: true });
  const previous = new Map(state.positions.filter(row => row.accountId === accountId && row.source === source).map(row => [row.pool, row]));
  let priceMissing = false;
  for (const balance of balances) {
    const old = previous.get(balance.id);
    const instrument = balance.listing ? listings.get(balance.listing.symbol) : undefined;
    const terms = balance.terms;
    // A listed position without a quote keeps its entry price and says so, rather than passing for a current price.
    if (terms && !instrument && terms.unitPriceUsd === null) priceMissing = true;
    const next = newPosition({ id: old?.id ?? crypto.randomUUID(), countryCode: old?.countryCode, ownerId, accountId, name: balance.name,
      instrumentId: instrument?.id ?? null, assetType: instrument ? 'equity' : 'private',
      valuationMode: instrument ? 'market' : terms ? 'manual_price' : 'manual_total',
      manualUnitPrice: terms && !instrument ? terms.unitPriceUsd ?? terms.entryPrice : null, manualTotalValue: terms ? null : balance.investedUsd,
      ...(terms ? { quantity: new Decimal(balance.investedUsd).div(terms.entryPrice).toSignificantDigits(16).toFixed(),
        entryPrice: terms.entryPrice, feePercent: terms.feePercent, profitFeePercent: terms.profitFeePercent } : {}),
      source, pool: balance.id, iconUrl: balance.iconUrl ?? old?.iconUrl, locked: true, unlockAt: balance.unlockAt,
      observedAt: now, priceObservedAt: now, observationId: observation.id, version: (old?.version ?? 0) + 1 });
    if (old) state.positions[state.positions.indexOf(old)] = next; else state.positions.push(next);
    previous.delete(balance.id);
  }
  if (priceMissing) problems.push({ source, accountId, code: 'romanson_price_missing' });
  for (const row of previous.values()) {
    if (!row.closed) Object.assign(row, { closed: true, quantity: row.quantity === null ? null : '0',
      manualTotalValue: row.valuationMode === 'manual_total' ? '0' : null, observedAt: now,
      priceObservedAt: now, observationId: observation.id, version: row.version + 1 });
  }
  Object.assign(account, { totalObservedAt: now, observationId: observation.id, detailComplete: true, stale: false });
  state.observations.push(observation);
  return observation;
}

export async function refreshRomansonAccount(account: Account, { state, rpc, config, transport, errors, manual }: SyncContext): Promise<SyncOutcome> {
  const current = state.accounts.find(row => row.id === account.id && row.version === account.version);
  if (!current) {
    errors.push({ source, accountId: account.id, code: 'romanson_account_changed' });
    return {};
  }
  const claim = await rpc<{ status: 'missing' | 'cooldown'; retryAfter?: string } | { status: 'ready'; encryptedPassword: string; login: string }>(
    'claim_romanson_refresh', { p_owner_id: account.ownerId, p_account_id: account.id, p_manual: manual }
  );
  if (claim.status !== 'ready') {
    if (claim.status === 'missing' || manual) errors.push({ source, accountId: account.id,
      code: claim.status === 'missing' ? 'romanson_not_configured' : 'romanson_cooldown', retryAfter: claim.retryAfter });
    return {};
  }
  try {
    const password = openPassword(claim.encryptedPassword, config.password, account.id);
    const result = await fetchRomansonBalances({ login: claim.login, password }, transport);
    if (result.login !== claim.login) throw new SourceError('romanson_identity_changed');
    const observation = await applyRomansonBalances(state, current, result.balances, new Date().toISOString(), rpc, transport, errors);
    current.version++;
    return { observation };
  } catch (error) {
    if (!(error instanceof SourceError)) throw error;
    errors.push({ source, accountId: account.id, code: error.code, retryAfter: error.retryAfter });
    return {};
  }
}
