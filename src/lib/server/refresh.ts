import { currencies } from '../catalog.ts';
import { createSnapshot, Decimal, isSynced, isYahooListing, walletsOutsideSyncLimit, type SyncSource } from '../domain/index.ts';
import type { Account, Observation } from '../domain/types.ts';
import { RequestError } from '../shared/operations.ts';
import { refreshProblemMessage, type RefreshProblem } from '../shared/refresh-errors.ts';
import { refreshBinanceAccount, refreshBinancePrices } from './binance.ts';
import { refreshBitcoinWallet } from './bitcoin.ts';
import { NO_HISTORY, type Database } from './database.ts';
import { syncWalletActivity } from './wallet-activity.ts';
import { refreshDeBankWallet } from './debank.ts';
import { sourceProblem, withBudget } from './http.ts';
import { fetchCryptoHistory, fetchCryptoPrices, fetchFx } from './prices.ts';
import { fetchStock, fetchStockHistory, stockQuoteForPortfolio } from './stocks.ts';
import { refreshRomansonAccount } from './romanson.ts';
import type { ServerConfig, StoredPortfolio, SyncContext, SyncOutcome } from './types.ts';
import { storeWalletPrices, walletPriceCandidates, type FetchedPrices } from './wallets.ts';

/** Time a scheduled invocation may spend before its 70-second HTTP budget runs out. */
const INVOCATION_BUDGET_MS = 62_000;

/** How each sync reads its service; every source in the registry has one. Manual accounts are confirmed by hand. */
const syncers: Record<SyncSource, (account: Account, context: SyncContext) => Promise<SyncOutcome>> = {
  binance: refreshBinanceAccount, bitcoin: refreshBitcoinWallet, debank: refreshDeBankWallet, romanson: refreshRomansonAccount
};

/** Loads about a month of price history for newly held tokens and tickers, so their change column starts complete. */
async function backfillPrices(state: StoredPortfolio, rpc: Database, transport: typeof fetch, deadline: number, errors: RefreshProblem[]) {
  const heldIds = new Set(state.positions.filter(position => !position.closed && position.valuationMode === 'market' && position.instrumentId).map(position => position.instrumentId!));
  const candidates = state.instruments.filter(instrument => heldIds.has(instrument.id) && (instrument.provider === 'defillama' || isYahooListing(instrument)));
  if (!candidates.length || deadline - Date.now() < 10_000) return;
  try {
    const claimed = new Set(await rpc<string[]>('claim_price_backfill', { p_instrument_ids: candidates.map(instrument => instrument.id), p_limit: candidates.length }));
    if (!claimed.size) return;
    const limited = withBudget(transport, 15_000);
    const history = new Map<string, { at: string; price: string }[]>();
    const tokens = candidates.filter(instrument => claimed.has(instrument.id) && instrument.provider === 'defillama');
    const tickers = candidates.filter(instrument => claimed.has(instrument.id) && instrument.provider === 'yahoo');
    await Promise.all([tokens.length > 0 && (async () => {
      try { for (const [id, points] of await fetchCryptoHistory(tokens, limited)) history.set(id, points); }
      catch (error) { errors.push(sourceProblem('crypto', error, 'crypto_history_unavailable')); }
    })(), ...tickers.map(async instrument => {
      try { history.set(instrument.id, await fetchStockHistory(instrument, limited)); }
      catch (error) { errors.push(sourceProblem('equity', error, 'stock_history_unavailable', { symbol: instrument.symbol })); }
    })]);
    // Failed requests and empty series remain eligible for the next hourly retry.
    // Stored in parts of at most 4,000 points, below the database's per-call limit.
    let part: [string, { at: string; price: string }[]][] = [];
    const store = async () => {
      if (part.length) await rpc('store_price_history', { p_points: part.flatMap(([instrumentId, points]) => points.map(point => ({ instrumentId, ...point }))), p_completed: part.map(([id]) => id) });
      part = [];
    };
    for (const entry of history) {
      if (!entry[1].length) continue;
      if (part.reduce((sum, [, points]) => sum + points.length, entry[1].length) > 4_000) await store();
      part.push(entry);
    }
    await store();
  } catch (error) { errors.push({ source: 'history', code: error instanceof RequestError ? error.code : 'history_unavailable' }); }
}

/**
 * One refresh run: exchange rates and market prices when due, then, in a run of its own, one account's balance sync in
 * turn, and the snapshot that records what changed.
 */
export async function runRefresh(ownerId: string, trigger: 'manual' | 'cron' | 'open', options: { accountId?: string; quotesOnly?: boolean; dailyDue?: boolean }, rpc: Database, config: ServerConfig, transport: typeof fetch = fetch): Promise<Record<string, unknown>> {
  const deadline = Date.now() + INVOCATION_BUDGET_MS;
  const lease = await rpc<{ status: string; runId: string; leaseToken: string; cursor?: number; nextAvailableAt?: string }>('acquire_refresh', { p_owner_id: ownerId, p_trigger: trigger });
  if (lease.status !== 'acquired') return { status: lease.status, runId: lease.runId, nextAvailableAt: lease.nextAvailableAt };
  const errors: RefreshProblem[] = [];
  let cursor = lease.cursor ?? 0;
  let changed = false;
  let nextAvailableAt: string | undefined;
  let deferred = false;
  try {
    const initial = await rpc<StoredPortfolio>('get_portfolio', { p_owner_id: ownerId, ...NO_HISTORY });
    const requested = options.accountId ? initial.accounts.find(account => account.id === options.accountId && !account.archived) : undefined;
    if (options.accountId && !requested) throw new RequestError('NOT_FOUND', 'Account not found.', 404);
    const outsideSyncLimit = walletsOutsideSyncLimit(initial.accounts, config.renderer?.walletLimit ?? null);
    // Every synced account takes its turn; DeBank wallets beyond a metered renderer's slots wait for one.
    const accounts = initial.accounts.filter(account => isSynced(account) && !account.archived && !outsideSyncLimit.has(account.id))
      .sort((left, right) => left.id.localeCompare(right.id));
    // The low cursor bit reserves a wallet turn so failing quotes cannot starve wallets.
    const walletIndex = accounts.length ? Math.floor(cursor / 2) % accounts.length : 0;
    const browserTurn = !options.quotesOnly && accounts.length > 0 && cursor % 2 === 1 && trigger !== 'open';
    const activeAccounts = new Set(initial.accounts.filter(account => !account.archived).map(account => account.id));
    const held = new Set(initial.positions.filter(position => !position.closed && position.valuationMode === 'market'
      && activeAccounts.has(position.accountId) && position.quantity !== null && new Decimal(position.quantity).gt(0)).map(position => position.instrumentId));
    const fetchedAt = new Map(initial.quotes.map(quote => [quote.instrumentId, Date.parse(quote.fetchedAt) || 0]));
    // Scheduled prices refresh once per clock hour, from hh:00; a manual refresh takes everything older than a minute.
    const hourStart = Math.floor(Date.now() / 3_600_000) * 3_600_000;
    const quoteDue = (id: string) => trigger === 'manual' ? Date.now() - (fetchedAt.get(id) ?? 0) >= 60_000 : (fetchedAt.get(id) ?? 0) < hourStart;
    // Every held ticker in one run, oldest first; only the request budget below limits it.
    const stocks = options.accountId || browserTurn ? [] : initial.instruments.filter(instrument => held.has(instrument.id) && isYahooListing(instrument) && quoteDue(instrument.id))
      .sort((left, right) => (fetchedAt.get(left.id) ?? 0) - (fetchedAt.get(right.id) ?? 0));
    // Held DefiLlama tokens and DeBank-valued wallet tokens that may now have a market price, in one hourly request.
    const cryptoHeld = options.accountId || browserTurn ? [] : [...new Map([...initial.instruments.filter(instrument => held.has(instrument.id) && instrument.provider === 'defillama'),
      ...walletPriceCandidates(initial)].map(instrument => [instrument.id, instrument])).values()];
    const binanceDue = options.accountId || browserTurn ? [] : initial.instruments.filter(instrument =>
      held.has(instrument.id) && instrument.provider === 'binance' && quoteDue(instrument.id));
    const cryptoDue = (cryptoHeld.length > 0 || binanceDue.length > 0) && (trigger === 'manual'
      ? binanceDue.length > 0 || cryptoHeld.some(instrument => quoteDue(instrument.id))
      : await rpc<boolean>('claim_quote_refresh', { p_source: `crypto:${ownerId}` }));
    const fetched: { crypto?: FetchedPrices } = {};
    // Separate quote and browser invocations keep the complete scheduled request within its 70-second budget.
    const fxClaimed = !options.accountId && await rpc<boolean>('claim_quote_refresh', { p_source: 'fx' });
    if ((stocks.length || cryptoDue) && accounts.length) cursor = walletIndex * 2 + 1;
    await Promise.all([fxClaimed && (async () => {
      try {
        const quotes = await fetchFx(currencies.map((currency) => currency.code), transport);
        if (quotes.length) {
          await rpc('store_quotes', { p_quotes: quotes });
          changed = true;
        }
      } catch (error) { errors.push(sourceProblem('fx', error, 'fx_unavailable')); }
    })(), stocks.length > 0 && (async () => {
      const stockTransport = withBudget(transport, 20_000);
      for (let offset = 0; offset < stocks.length && !stockTransport.signal.aborted; offset += 4) {
        await Promise.all(stocks.slice(offset, offset + 4).map(async instrument => {
          try {
            const fetched = await fetchStock(instrument.providerId!, stockTransport);
            // Older restores assigned a UUID to the listing. Keep its references and check the provider's identity
            // against the held metadata at that ID before storing the provider's instrument and price.
            fetched.instrument.id = fetched.quote.id = fetched.quote.instrumentId = instrument.id;
            const result = stockQuoteForPortfolio(fetched, initial);
            if (result.quote !== fetched.quote) return;
            await rpc('store_quotes', { p_quotes: [result.quote], p_instruments: [result.instrument] });
            changed = true;
          } catch (error) {
            errors.push(sourceProblem('equity', error, 'stock_unavailable', { symbol: instrument.symbol }));
          }
        }));
      }
    })(), cryptoDue && cryptoHeld.length > 0 && (async () => {
      try { fetched.crypto = await fetchCryptoPrices(cryptoHeld, withBudget(transport, 20_000)); }
      catch (error) { errors.push(sourceProblem('crypto', error, 'crypto_unavailable')); }
    })(), cryptoDue && binanceDue.length > 0 && (async () => {
      const quotes = await refreshBinancePrices(binanceDue, rpc, withBudget(transport, 20_000), errors);
      if (quotes.length) changed = true;
    })()]);
    const state = await rpc<StoredPortfolio>('get_portfolio', { p_owner_id: ownerId });
    if (fetched.crypto && (await storeWalletPrices(state, fetched.crypto, { bump: true }, rpc)).changed) changed = true;
    if (fetched.crypto || stocks.length) await backfillPrices(state, rpc, transport, deadline, errors);
    let scanTransfers = false;
    const observations: Observation[] = [];
    const account = requested ?? accounts[walletIndex];
    if (!options.quotesOnly && !fxClaimed && !stocks.length && !cryptoDue && account && trigger !== 'open') {
      if (!options.accountId) cursor = (walletIndex + 1) * 2;
      const sync = isSynced(account) ? syncers[account.source] : undefined;
      const outcome = sync ? await sync(account, { state, rpc, config, transport, errors, lease, outsideSyncLimit, deadline, requested: !!options.accountId, manual: trigger === 'manual' }) : {};
      scanTransfers = !!outcome.scanTransfers;
      if (!sync) errors.push({ source: 'debank', accountId: account.id, code: 'manual_confirmation_required' });
      if (outcome.changed) changed = true;
      if (outcome.observations?.length) {
        observations.push(...outcome.observations);
        changed = true;
      }
      if (outcome.deferred) {
        deferred = true;
        nextAvailableAt = outcome.deferred.nextAvailableAt;
        // Keep the deferred wallet queued unless that would block a sync that does not need its browser slot.
        if (!options.accountId && outcome.deferred.keepTurn && !accounts.some(row => row.source === 'binance' || row.source === 'romanson')) cursor = walletIndex * 2;
      }
    }
    if (changed || options.dailyDue) {
      const now = new Date().toISOString();
      const key = options.dailyDue ? `daily:${ownerId}:${now.slice(0, 10)}` : `refresh:${lease.runId}`;
      const snapshot = createSnapshot(state, { id: crypto.randomUUID(), ownerId, timestamp: now, reason: options.dailyDue ? 'daily' : 'refresh', idempotencyKey: key, previous: state.snapshots.at(-1), detailed: Boolean(options.dailyDue) });
      if (!changed) snapshot.carryOnly = true;
      await rpc('commit_portfolio', { p_owner_id: ownerId, p_expected_version: state.version, p_idempotency_key: key, p_state: state, p_snapshot: snapshot, p_action: options.dailyDue ? 'daily' : 'refresh', p_observations: observations });
    }
    // The journal has its own retry cursor; an unavailable explorer must not prevent a balance commit.
    if (account && scanTransfers && deadline > Date.now()) {
      try { await syncWalletActivity(account,rpc,transport,deadline-Date.now()); }
      catch { /* The next wallet sync retries a failed journal write. */ }
    }
    const status = deferred ? 'deferred' : errors.length ? 'partial' : 'success';
    await rpc('finish_refresh', { p_run_id: lease.runId, p_lease_token: lease.leaseToken, p_status: status, p_errors: described(errors), p_cursor: cursor });
    return { status: status === 'success' ? 'complete' : status, runId: lease.runId, errors: described(errors), nextAvailableAt, ...(options.quotesOnly ? { updated: changed } : {}) };
  } catch (error) {
    if (!(error instanceof RequestError)) console.error('Refresh failed', error);
    await rpc('finish_refresh', { p_run_id: lease.runId, p_lease_token: lease.leaseToken, p_status: 'error', p_errors: described([...errors, { source: 'coordinator', code: error instanceof RequestError ? error.code : 'refresh_failed' }]), p_cursor: cursor });
    throw error;
  }
}

/** Each problem with its explanation, which the app's refresh log and agents show as is. */
const described = (problems: RefreshProblem[]) => problems.map(problem => ({ ...problem, message: refreshProblemMessage(problem) }));
