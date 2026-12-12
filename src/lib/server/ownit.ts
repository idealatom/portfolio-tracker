import { parse } from 'node-html-parser';
import { Decimal, isDecimal, isIsoDay, isOwnItListing, isUuid, mergeQuotes, newInstrument, newObservation, newPosition, validatePosition } from '../domain/index.ts';
import type { Account, Instrument, PortfolioData, Position } from '../domain/types.ts';
import { ownItIconOrigin, safeIconUrl } from '../shared/icon-origins.ts';
import type { RefreshProblem } from '../shared/refresh-errors.ts';
import type { Database } from './database.ts';
import { jsonObject, SourceError, withBudget } from './http.ts';
import { OwnItSession } from './ownit-session.ts';
import { fetchStockQuotes } from './stocks.ts';
import type { SyncContext, SyncOutcome } from './types.ts';

// Two guard digits keep shares × average price exact at the portfolio's working precision.
const AveragePrice = Decimal.clone({ precision: Decimal.precision + 2 });
const source = 'ownit';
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

/** The public catalog omits private rounds. Read just the rounds still held, once per slug. */
async function heldDeals(slugs: string[], session: OwnItSession, transport: typeof fetch) {
  const deals = new Map<string, Doc>();
  for (let i = 0; i < slugs.length; i += 4) {
    await Promise.all(slugs.slice(i, i + 4).map(async slug => {
      const deal = await session.opportunity(slug, transport);
      check(deal.slug === slug);
      deals.set(slug, deal);
    }));
  }
  return deals;
}

/** Older deals put the same labelled terms in paragraphs. Never assume a term based on the deal type. */
function lockTerms(content: Doc, listingDate: string | null) {
  const locks = new Set<string>();
  if (Array.isArray(content.keyTerms)) {
    for (const term of content.keyTerms) {
      if (term?.label === 'Lock-up' && typeof term.value === 'string') locks.add(term.value.trim());
    }
  }
  if (typeof content.descriptionHtml === 'string') {
    for (const p of parse(content.descriptionHtml).querySelectorAll('p')) {
      const match = /^Lock-up\s*:\s*(.+)$/i.exec(p.text.trim());
      if (match) locks.add(match[1].trim());
    }
  }
  const withdrawalRestriction = [...locks].join(' / ');
  const duration = /^(\d{1,3}) months?(?: lock-ups?| from the listing date)?\.?$/i.exec(withdrawalRestriction);
  const months = duration ? Number(duration[1]) : withdrawalRestriction === 'Full unlock' ? 0 : null;
  if (months === null) return { withdrawalRestriction };
  if (!listingDate) return { withdrawalRestriction, locked: months > 0 ? true : undefined };

  // Calendar months from the listing, clamping the day at the end of the target month.
  const date = new Date(listingDate);
  const day = date.getUTCDate();
  date.setUTCMonth(date.getUTCMonth() + months + 1, 0);
  date.setUTCDate(Math.min(day, date.getUTCDate()));
  return { withdrawalRestriction, locked: true, unlockAt: date.toISOString().slice(0, 10) + 'T00:00:00Z' };
}

/** Use the current allocation for shares and the reported remaining cost for the average entry. */
function investmentTerms(row: Doc, allocation: InstanceType<typeof Decimal>) {
  if (row.purchasePriceUsd === null) return {};
  const entry = amount(row.purchasePriceUsd);
  const cost = row.otcPerformance == null ? allocation : amount(object(row.otcPerformance).openCostUsd);
  check(entry.gt(0) && cost.gt(0));
  const fixed = row.positionFlatFeeUsd;
  check(fixed === undefined || (typeof fixed === 'number' && Number.isFinite(fixed) && fixed >= 0));
  check(row.flatFeeTotalUsd === undefined || fixed !== undefined);
  // A percentage is taken out before purchase. A fixed fee is settled on sale.
  const feePercent = percent(row.flatFeeBps, 9999);
  const paid = row.flatFeeTotalUsd === undefined ? allocation.times(new Decimal(100).minus(feePercent)).div(100) : allocation;
  const shares = paid.div(entry).toDecimalPlaces(18, Decimal.ROUND_DOWN);
  check(shares.gt(0));
  const profitFeePercent = percent(row.ownitFeeBps);
  return {
    quantity: shares.toFixed(),
    entryPrice: new AveragePrice(cost).div(shares).toFixed(),
    ...(fixed ? { feeAmount: new Decimal(fixed).toFixed() } : {}),
    ...(profitFeePercent !== '0' ? { profitFeePercent } : {})
  };
}

/** Build the whole next balance before writing prices or changing the state used for daily snapshots. */
export async function syncOwnIt(session: OwnItSession, account: Account, state: PortfolioData, rpc: Database,
  transport: typeof fetch, errors: RefreshProblem[] = []) {
  const request = withBudget(transport, 35_000);
  const history = await pages(offset => session.history(offset, request));
  const holdings = history.flatMap(row => {
    check(typeof row.pending === 'boolean');
    if (row.pending) return [];
    const allocation = amount(row.allocationExact);
    if (allocation.isZero()) return [];
    check(typeof row.slug === 'string');
    return [{ row, slug: row.slug, allocation }];
  });
  const slugs = [...new Set(holdings.map(holding => holding.slug))];
  const [cash, deals] = await Promise.all([session.cash(request), heldDeals(slugs, session, request)]);
  const units = cash.investableUnits;
  check(typeof units === 'string' && /^\d{1,80}$/.test(units));

  const now = new Date().toISOString();
  const { ownerId, id: accountId } = account;
  const observation = newObservation({ id: crypto.randomUUID(), ownerId, accountId, source, observedAt: now, fetchedAt: now,
    parserVersion: 'ownit-v1', detailComplete: true });
  const previous = new Map(state.positions.filter(p => p.accountId === accountId && p.source === source).map(p => [p.pool, p]));
  const next = new Map<string, Position>();
  const saved = new Map(state.instruments.filter(isOwnItListing).map(i => [i.providerId, i]));
  const listings = new Map<string, Instrument>();
  const seen = new Set<string>();
  function add(pool: string, name: string, fields: Partial<Position>) {
    const old = previous.get(pool);
    const position = newPosition({ id: old?.id ?? crypto.randomUUID(), ownerId, accountId, source, pool, name,
      observedAt: now, observationId: observation.id, version: (old?.version ?? 0) + 1, ...fields });
    next.set(position.id, position);
    previous.delete(pool);
  }
  for (const { row, slug, allocation } of holdings) {
    const { opportunityId: id, opportunityName, chainId, tokenAddress, marketTicker } = row;
    check(isUuid(id) && typeof opportunityName === 'string' && opportunityName.trim() && opportunityName.length <= 180
      && (chainId === null || Number.isSafeInteger(chainId))
      && (tokenAddress === null || (typeof tokenAddress === 'string' && /^[a-zA-Z0-9]{1,128}$/.test(tokenAddress))));
    const key = 'ownit:' + id + ':' + chainId + ':' + (typeof tokenAddress === 'string' && tokenAddress.startsWith('0x') ? tokenAddress.toLowerCase() : tokenAddress);
    check(!seen.has(key));
    seen.add(key);
    check(typeof row.token === 'string' && ['USD', 'USDT', 'USDC'].includes(row.token.toUpperCase()));
    const deal = deals.get(slug);
    check(deal && deal.id === id);
    const content = object(deal.content);
    const src = content.image && object(content.image).src;
    const iconUrl = typeof src === 'string' && src.startsWith('/images/') ? safeIconUrl(ownItIconOrigin + src) ?? undefined : undefined;
    const name = opportunityName.trim();
    const date = deal.listingDate;
    check(date == null || isIsoDay(date));
    const listed = marketTicker != null && (date ? date <= now.slice(0, 10) : row.purchasePriceUsd !== null);
    let listing: Instrument | undefined;
    if (listed) {
      check(row.purchasePriceUsd !== null && typeof marketTicker === 'string');
      listing = saved.get(slug) ?? listings.get(slug) ?? newInstrument({ id: 'ownit:' + slug, provider: source, providerId: slug,
        symbol: marketTicker, assetType: 'equity', name, exchange: typeof row.listingMarket === 'string' ? row.listingMarket : 'OwnIt', iconUrl: iconUrl ?? null });
      check(isOwnItListing(listing) && listing.symbol === marketTicker);
      listings.set(slug, listing);
    }
    add(key, name, { iconUrl, ...lockTerms(content, listed && date ? date : null), ...investmentTerms(row, allocation),
      ...(listing ? { assetType: 'equity', instrumentId: listing.id, valuationMode: 'market' }
        : { assetType: 'private', valuationMode: 'manual_total', manualTotalValue: allocation.toFixed() }) });
  }
  // Only settled cash belongs in the portfolio. Subsequent payouts arrive in this same balance.
  const usd = new Decimal(units).div('1e36');
  if (usd.gt(0)) add('ownit:usd', 'OwnIt USD', { quantity: usd.toFixed(), locked: false, priceObservedAt: now });
  for (const old of previous.values()) {
    if (!old.closed) next.set(old.id, { ...old, closed: true, quantity: old.quantity === null ? null : '0',
      manualTotalValue: old.valuationMode === 'manual_total' ? '0' : null, observedAt: now,
      priceObservedAt: now, observationId: observation.id, version: old.version + 1 });
  }

  const instruments = [...listings.values()];
  const added = instruments.filter(i => !saved.has(i.providerId));
  const all = state.instruments.concat(added);
  for (const position of next.values()) check(!validatePosition(position, all).length);
  const { quotes } = await fetchStockQuotes(instruments, state, transport, errors, accountId);
  if (added.length || quotes.length) await rpc('store_quotes', { p_instruments: added, p_quotes: quotes });

  state.instruments = all;
  state.quotes = mergeQuotes(state.quotes, quotes);
  state.positions = [...state.positions.filter(p => !next.has(p.id)), ...next.values()];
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
    try {
      const observation = await syncOwnIt(session, current, state, rpc, request, errors);
      current.version++;
      return { observation };
    } finally {
      // A verified replacement may already have invalidated the old session, even if the portfolio read failed.
      if (session.changed) await rpc('rotate_ownit_session', { ...params, p_previous: claim.encryptedSession, p_next: session.seal(config.password, account.id) });
    }
  } catch (error) {
    if (!(error instanceof SourceError)) throw error;
    errors.push({ source, accountId: account.id, code: error.code, retryAfter: error.retryAfter });
    return {};
  }
}
