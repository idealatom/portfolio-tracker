import { parse } from 'node-html-parser';
import { Decimal, isDecimal, isIsoDate, isIsoDay, isOwnItListing, isUuid, mergeQuotes, newInstrument, newObservation, newPosition, quoteIndex } from '../domain/index.ts';
import type { Account, Instrument, PortfolioData, Quote } from '../domain/types.ts';
import { ownItIconOrigin, safeIconUrl } from '../shared/icon-origins.ts';
import type { Database } from './database.ts';
import { fetchJson, jsonObject, SourceError, withBudget } from './http.ts';
import { ownItApi, OwnItSession } from './ownit-session.ts';
import type { SyncContext, SyncOutcome } from './types.ts';

// Two guard digits keep shares × average price exact at the portfolio's working precision.
const AveragePrice = Decimal.clone({ precision: Decimal.precision + 2 });
const source = 'ownit';
const publicApi = ownItApi + '/ui/opportunities';
type Doc = Record<string, unknown>;
const object = (value: unknown) => jsonObject(value, source);
function check(value: unknown): asserts value {
  if (!value) throw new SourceError('ownit_invalid_response');
}
function amount(value: unknown) {
  check(isDecimal(value));
  return new Decimal(value);
}
function percent(bps: unknown, max = 10000) {
  check(typeof bps === 'number' && Number.isInteger(bps) && bps >= 0 && bps <= max);
  return new Decimal(bps).div(100).toFixed();
}

/** Never reconcile a partial list: a missing page would turn live investments into exits. */
async function pages(read: (offset: number) => Promise<Doc>) {
  const rows: Doc[] = [];
  let total: number | undefined;
  for (;;) {
    const page = await read(rows.length);
    check(Array.isArray(page.items) && page.items.length <= 100 && typeof page.totalCount === 'number'
      && Number.isSafeInteger(page.totalCount) && page.totalCount <= 10000);
    total ??= page.totalCount;
    check(page.totalCount === total);
    rows.push(...page.items.map(object));
    if (page.nextOffset === null) {
      check(rows.length === total);
      return rows;
    }
    check(page.items.length && page.nextOffset === rows.length && rows.length < total);
  }
}

async function catalog(transport: typeof fetch) {
  const items = await pages(async offset => object(await fetchJson(transport, publicApi + '?status=ALL&limit=100&offset=' + offset,
    { source, timeoutMs: 30_000, maxBytes: 4 * 1024 * 1024 })));
  const deals = new Map<string, Doc>();
  for (const item of items) {
    check(isUuid(item.id) && !deals.has(item.id));
    deals.set(item.id, item);
  }
  return deals;
}

/** Quotes need no session and keep refreshing independently of the private portfolio. */
export async function fetchOwnItQuote(instrument: Instrument, transport: typeof fetch) {
  check(isOwnItListing(instrument));
  const data = object(await fetchJson(transport, publicApi + '/' + instrument.providerId + '/market-quote', {
    source, maxBytes: 512 * 1024, status: code => code === 404 ? 'ownit_price_missing' : undefined
  }));
  check(data.symbol === instrument.symbol && typeof data.usdPrice === 'number' && Number.isFinite(data.usdPrice)
    && data.usdPrice > 0 && isIsoDate(data.quotedAt));
  const quote: Quote = { id: instrument.id, instrumentId: instrument.id, price: new Decimal(data.usdPrice).toFixed(), currency: 'USD',
    kind: 'delayed', observedAt: data.quotedAt, fetchedAt: new Date().toISOString(), dataDate: null, source: 'OwnIt', stale: false };
  return { instrument, quote };
}

interface Holding {
  key: string;
  name: string;
  amount: string;
  iconUrl?: string;
  restriction?: string;
  locked?: boolean;
  unlockAt?: string;
  lot?: { shares: InstanceType<typeof Decimal>; cost: InstanceType<typeof Decimal>; fee: InstanceType<typeof Decimal>; profitFeePercent: string };
  listing?: Instrument;
}

/** Older deals put the same labelled terms in paragraphs. Only an explicit full unlock has a known date. */
function lockTerms(content: Doc | undefined, listingDate: unknown) {
  const locks = new Set<string>();
  if (Array.isArray(content?.keyTerms)) {
    for (const term of content.keyTerms) {
      if (term?.label === 'Lock-up' && typeof term.value === 'string') locks.add(term.value.trim());
    }
  }
  if (typeof content?.descriptionHtml === 'string') {
    for (const p of parse(content.descriptionHtml).querySelectorAll('p')) {
      const match = /^Lock-up\s*:\s*(.+)$/i.exec(p.text.trim());
      if (match) locks.add(match[1].trim());
    }
  }
  const unlockAt = locks.size === 1 && locks.has('Full unlock') && isIsoDay(listingDate) ? listingDate + 'T00:00:00Z' : undefined;
  return { locked: unlockAt ? true : undefined, restriction: [...locks].sort((a, b) => a.length - b.length)[0]?.slice(0, 300), unlockAt };
}

function investments(rows: Doc[], deals: Map<string, Doc>) {
  const balances: Holding[] = [];
  const seen = new Set<string>();
  const otcDeals = new Set(rows.filter(row => row.otcPerformance).map(row => row.opportunityId));
  const combined = new Map<string, Holding>();
  for (const row of rows) {
    const { opportunityId: id, opportunityName, chainId, tokenAddress, slug, marketTicker, purchasePriceUsd } = row;
    check(isUuid(id) && typeof opportunityName === 'string' && opportunityName.trim() && opportunityName.length <= 180
      && (chainId === null || Number.isSafeInteger(chainId))
      && (tokenAddress === null || (typeof tokenAddress === 'string' && /^[a-zA-Z0-9]{1,128}$/.test(tokenAddress)))
      && typeof row.pending === 'boolean' && Array.isArray(row.transactions));
    const key = 'ownit:' + id + ':' + chainId + ':' + (typeof tokenAddress === 'string' && tokenAddress.startsWith('0x') ? tokenAddress.toLowerCase() : tokenAddress);
    check(!seen.has(key));
    seen.add(key);
    // allocationExact already accounts for refunds (including empty refunded strings), secondary trades and partial exits.
    const allocation = amount(row.allocationExact);
    if (allocation.isZero() && !row.pendingSale) continue;
    check(typeof row.token === 'string' && ['USD', 'USDT', 'USDC'].includes(row.token.toUpperCase()));
    const deal = deals.get(id);
    const content = deal && object(deal.content);
    const src = content?.image && object(content.image).src;
    const iconUrl = typeof src === 'string' && src.startsWith('/images/') ? safeIconUrl(ownItIconOrigin + src) ?? undefined : undefined;
    const name = opportunityName.trim();
    if (row.pendingSale) {
      const pending = amount(object(row.pendingSale).netUsd);
      if (pending.gt(0)) balances.push({ key: key + ':pending', name: name + ' · Pending payout', amount: pending.toFixed(), locked: true, iconUrl });
    }
    if (allocation.isZero()) continue;
    const holding: Holding = { key, name, amount: allocation.toFixed(), iconUrl, ...lockTerms(content, deal?.listingDate) };
    if (purchasePriceUsd !== null) {
      const entry = amount(purchasePriceUsd);
      check(entry.gt(0));
      const feePercent = percent(row.flatFeeBps, 9999);
      const profitFeePercent = percent(row.ownitFeeBps);
      const fixed = row.positionFlatFeeUsd;
      check(fixed === undefined || (typeof fixed === 'number' && Number.isFinite(fixed) && fixed >= 0));
      check(row.flatFeeTotalUsd === undefined || fixed !== undefined);
      // OwnIt takes a percentage fee out of the allocation before converting to shares.
      const paid = row.flatFeeTotalUsd === undefined ? allocation.times(new Decimal(100).minus(feePercent)).div(100) : allocation;
      const shares = paid.div(entry).toDecimalPlaces(18, Decimal.ROUND_DOWN);
      check(shares.gt(0));
      const cost = row.otcPerformance ? amount(object(row.otcPerformance).openCostUsd) : allocation;
      holding.lot = { shares, cost, fee: new Decimal(fixed ?? 0), profitFeePercent };
      if (marketTicker != null) {
        check(typeof marketTicker === 'string' && typeof slug === 'string' && (!deal || deal.slug === slug));
        const instrument = newInstrument({ id: 'ownit:' + slug, provider: source, providerId: slug, symbol: marketTicker,
          assetType: 'equity', name, exchange: typeof row.listingMarket === 'string' ? row.listingMarket : 'OwnIt', iconUrl: iconUrl ?? null });
        check(isOwnItListing(instrument));
        holding.listing = instrument;
      }
    }
    // For OTC transfers OwnIt charges carry on the combined proceeds and basis of the round.
    // Merge its priced lots after calculating each one's net shares at full precision.
    if (otcDeals.has(id) && holding.listing && holding.lot) {
      holding.key = 'ownit:' + id + ':otc';
      const previous = combined.get(id);
      if (previous) {
        const a = previous.lot, b = holding.lot;
        check(a && previous.listing?.id === holding.listing.id && a.profitFeePercent === b.profitFeePercent);
        a.shares = a.shares.plus(b.shares);
        a.cost = a.cost.plus(b.cost);
        a.fee = a.fee.plus(b.fee);
        continue;
      }
      combined.set(id, holding);
    }
    balances.push(holding);
  }
  return balances;
}

/** Fold purchase fees and partial sales into the average cost per remaining share, once per round. */
function investmentTerms({ lot, listing }: Holding) {
  if (!lot) return {};
  check(lot.cost.gt(0));
  return {
    quantity: lot.shares.toFixed(),
    entryPrice: new AveragePrice(lot.cost).div(lot.shares).toFixed(),
    ...(listing && lot.fee.gt(0) ? { feeAmount: lot.fee.toFixed() } : {}),
    ...(listing && lot.profitFeePercent !== '0' ? { profitFeePercent: lot.profitFeePercent } : {})
  };
}

async function balances(session: OwnItSession, transport: typeof fetch) {
  const request = withBudget(transport, 35_000);
  const rows = await pages(offset => session.history(offset, request));
  const [cash, deals] = await Promise.all([session.cash(request), rows.length ? catalog(request) : new Map<string, Doc>()]);
  const units = cash.investableUnits;
  check(typeof units === 'string' && /^\d{1,80}$/.test(units));
  const result = investments(rows, deals);
  // This is the one available cash balance. Withdrawable funds and past payouts are not additional holdings.
  if (new Decimal(units).gt(0)) result.push({ key: 'ownit:usd', name: 'OwnIt USD', locked: false, amount: new Decimal(units).div('1e36').toFixed() });
  return result;
}

async function linkListings(holdings: Holding[], state: PortfolioData, rpc: Database, transport: typeof fetch) {
  const saved = new Map(state.instruments.filter(isOwnItListing).map(i => [i.providerId, i]));
  const requested = new Map<string, Instrument>();
  for (const holding of holdings) {
    if (!holding.listing) continue;
    const previous = saved.get(holding.listing.providerId) ?? requested.get(holding.listing.id);
    if (previous) {
      check(previous.symbol === holding.listing.symbol);
      holding.listing = previous;
    }
    requested.set(holding.listing.id, holding.listing);
  }
  const instruments = [...requested.values()];
  if (!instruments.length) return;
  const prices = quoteIndex(state.quotes);
  const quotes: Quote[] = [];
  const request = withBudget(transport, 20_000);
  for (let offset = 0; offset < instruments.length; offset += 4) {
    await Promise.all(instruments.slice(offset, offset + 4).map(async instrument => {
      const current = prices.market(instrument.id);
      if (current && Date.now() - Date.parse(current.fetchedAt) < 60_000) return;
      try {
        quotes.push((await fetchOwnItQuote(instrument, request)).quote);
      } catch (error) {
        if (!(error instanceof SourceError && error.code === 'ownit_price_missing')) throw error;
      }
    }));
  }
  const added = instruments.filter(i => !saved.has(i.providerId));
  if (added.length || quotes.length) await rpc('store_quotes', { p_instruments: added, p_quotes: quotes });
  state.instruments.push(...added);
  state.quotes = mergeQuotes(state.quotes, quotes);
}

export async function syncOwnIt(session: OwnItSession, account: Account, state: PortfolioData, rpc: Database, transport: typeof fetch) {
  const holdings = await balances(session, transport);
  await linkListings(holdings, state, rpc, transport);
  const now = new Date().toISOString();
  const { ownerId, id: accountId } = account;
  const observation = newObservation({ id: crypto.randomUUID(), ownerId, accountId, source, observedAt: now, fetchedAt: now,
    parserVersion: 'ownit-v1', detailComplete: true });
  const previous = state.positions.filter(row => row.accountId === accountId && row.source === source);
  const byKey = new Map(previous.map(row => [row.pool, row]));
  const remaining = new Set(previous);
  for (const holding of holdings) {
    const old = byKey.get(holding.key);
    const cash = holding.key === 'ownit:usd';
    const next = newPosition({
      id: old?.id ?? crypto.randomUUID(), accountId, ownerId, name: holding.name, source, pool: holding.key,
      version: (old?.version ?? 0) + 1, observedAt: now, priceObservedAt: now, observationId: observation.id,
      iconUrl: holding.iconUrl, locked: holding.locked,
      unlockAt: holding.unlockAt ?? null, withdrawalRestriction: holding.restriction ?? '',
      ...investmentTerms(holding),
      ...(cash ? { assetType: 'cash', valuationMode: 'fx', quantity: holding.amount } :
        holding.listing ? { assetType: 'equity', instrumentId: holding.listing.id, valuationMode: 'market' } :
          { assetType: 'private', valuationMode: 'manual_total', manualTotalValue: holding.amount })
    });
    if (old) { state.positions[state.positions.indexOf(old)] = next; remaining.delete(old); }
    else state.positions.push(next);
  }
  for (const row of remaining) {
    if (row.closed) continue;
    Object.assign(row, { closed: true, quantity: row.quantity === null ? null : '0',
      manualTotalValue: row.valuationMode === 'manual_total' ? '0' : null, observedAt: now,
      priceObservedAt: now, observationId: observation.id, version: row.version + 1 });
  }
  Object.assign(account, { totalObservedAt: now, detailComplete: true, stale: false, observationId: observation.id });
  state.observations.push(observation);
  return observation;
}

export async function refreshOwnItAccount(account: Account, { state, rpc, config, transport, errors, manual, deadline }: SyncContext): Promise<SyncOutcome> {
  const current = state.accounts.find(row => row.id === account.id && row.version === account.version);
  if (!current) {
    errors.push({ source, accountId: account.id, code: 'ownit_account_changed' });
    return {};
  }
  const params = { p_owner_id: account.ownerId, p_account_id: account.id };
  const claim = await rpc<{ status: 'missing' | 'cooldown'; retryAfter?: string } | { status: 'ready'; encryptedSession: string; ownitId: string }>(
    'claim_ownit_refresh', { ...params, p_manual: manual }
  );
  if (claim.status !== 'ready') {
    if (claim.status === 'missing' || manual) errors.push({ source, accountId: account.id,
      code: claim.status === 'missing' ? 'ownit_not_configured' : 'ownit_cooldown', retryAfter: claim.retryAfter });
    return {};
  }
  try {
    const request = withBudget(transport, Math.max(0, deadline - Date.now() - 1_000));
    const session = OwnItSession.open(claim.encryptedSession, config.password, account.id);
    if (current.ownitId !== claim.ownitId || await session.identify(request) !== claim.ownitId) throw new SourceError('ownit_identity_changed');
    const observation = await syncOwnIt(session, current, state, rpc, request);
    if (session.changed) await rpc('rotate_ownit_session', { ...params, p_previous: claim.encryptedSession, p_next: session.seal(config.password, account.id) });
    current.version++;
    return { observation };
  } catch (error) {
    if (!(error instanceof SourceError)) throw error;
    errors.push({ source, accountId: account.id, code: error.code, retryAfter: error.retryAfter });
    return {};
  }
}
