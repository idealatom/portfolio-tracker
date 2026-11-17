import { currencies } from '../catalog.ts';
import { createSnapshot, debankObservationStale, Decimal } from '../domain/index.ts';
import type { Observation, Position } from '../domain/types.ts';
import type { Rpc, ServerConfig, StoredPortfolio } from './api.ts';
import { fetchDeBank, fetchFx, SourceError } from './sources.ts';
import { RequestError } from '../shared/operations.ts';
import { refreshProblemMessage, type RefreshProblem } from '../shared/refresh-errors.ts';
import { fetchStock, fetchStockHistory, stockQuoteForPortfolio } from './stocks.ts';
import { applyBinanceBalances, binanceAccount, fetchBinanceBalances, fetchBinanceQuotes } from './binance.ts';
import { fetchCryptoHistory, fetchCryptoPrices } from './prices.ts';
import { lockedByLabel, priceWalletHoldings, walletInstrument, walletPriceCandidates, type FetchedPrices } from './wallets.ts';

/** Time a scheduled invocation may spend before its 70-second HTTP budget runs out. */
const INVOCATION_BUDGET_MS = 62_000;

export async function runRefresh(ownerId: string, trigger: 'manual' | 'cron' | 'open', options: { accountId?: string; dailyDue?: boolean }, rpc: Rpc, config: ServerConfig, transport: typeof fetch = fetch): Promise<Record<string, unknown>> {
  const startedAt = Date.now();
  const lease = await rpc<{ status: string; runId: string; leaseToken: string; cursor?: number; nextAvailableAt?: string }>('acquire_refresh', { p_owner_id: ownerId, p_trigger: trigger });
  if (lease.status !== 'acquired') return { status: lease.status, runId: lease.runId, nextAvailableAt: lease.nextAvailableAt };
  const errors: { source: string; code: string; accountId?: string; symbol?: string; retryAfter?: string | null }[] = [];
  let cursor = lease.cursor ?? 0;
  let changed = false;
  let nextAvailableAt: string | undefined;
  let deferred = false;
  const budgeted = (base: typeof fetch, milliseconds: number): typeof fetch => {
    const budget = AbortSignal.timeout(milliseconds);
    return (input, init) => base(input, { ...init, signal: AbortSignal.any(init?.signal ? [budget, init.signal] : [budget]) });
  };
  /** Moves wallet holdings to fetched market prices and stores the shared instruments and quotes before the portfolio commit. */
  const storeWalletPrices = async (state: StoredPortfolio, prices: FetchedPrices, scope: { accountId?: string; bump: boolean }) => {
    const priced = priceWalletHoldings(state, prices, scope);
    const known = new Set(state.instruments.map(instrument => instrument.id));
    const quotes = priced.quotes.filter(quote => quote.instrumentId && known.has(quote.instrumentId));
    if (quotes.length || priced.instruments.length) await rpc('store_quotes', { p_quotes: quotes, p_instruments: priced.instruments });
    return { ...priced, changed: priced.converted > 0 || quotes.length > 0 };
  };
  /** Loads about a month of price history for newly held tokens and tickers, so their change column starts complete. */
  const backfillPrices = async (state: StoredPortfolio) => {
    const heldIds = new Set(state.positions.filter(position => !position.closed && position.valuationMode === 'market' && position.instrumentId).map(position => position.instrumentId!));
    const candidates = state.instruments.filter(instrument => heldIds.has(instrument.id) && (instrument.provider === 'defillama'
      || (instrument.provider === 'yahoo' && instrument.id === `yahoo:${instrument.providerId}`)));
    if (!candidates.length || INVOCATION_BUDGET_MS - (Date.now() - startedAt) < 10_000) return;
    try {
      const claimed = new Set(await rpc<string[]>('claim_price_backfill', { p_instrument_ids: candidates.map(instrument => instrument.id), p_limit: candidates.length }));
      if (!claimed.size) return;
      const limited = budgeted(transport, 15_000);
      const history = new Map<string, { at: string; price: string }[]>();
      const tokens = candidates.filter(instrument => claimed.has(instrument.id) && instrument.provider === 'defillama');
      const tickers = candidates.filter(instrument => claimed.has(instrument.id) && instrument.provider === 'yahoo');
      await Promise.all([tokens.length > 0 && (async () => {
        try { for (const [id, points] of await fetchCryptoHistory(tokens, limited)) history.set(id, points); }
        catch (error) { errors.push({ source: 'crypto', code: error instanceof SourceError ? error.code : 'crypto_history_unavailable' }); }
      })(), ...tickers.map(async instrument => {
        try { history.set(instrument.id, await fetchStockHistory(instrument, limited)); }
        catch (error) { errors.push({ source: 'equity', symbol: instrument.symbol, code: error instanceof SourceError ? error.code : 'stock_history_unavailable' }); }
      })]);
      // Tickers or tokens that failed are not marked complete, so a later run retries them after a day.
      // Stored in parts of at most 4,000 points, below the database's per-call limit.
      let part: [string, { at: string; price: string }[]][] = [];
      const store = async () => {
        if (part.length) await rpc('store_price_history', { p_points: part.flatMap(([instrumentId, points]) => points.map(point => ({ instrumentId, ...point }))), p_completed: part.map(([id]) => id) });
        part = [];
      };
      for (const entry of history) {
        if (part.reduce((sum, [, points]) => sum + points.length, entry[1].length) > 4_000) await store();
        part.push(entry);
      }
      await store();
    } catch (error) { errors.push({ source: 'history', code: error instanceof RequestError ? error.code : 'history_unavailable' }); }
  };
  try {
    const initial = await rpc<StoredPortfolio>('get_portfolio', { p_owner_id: ownerId });
    if (options.accountId && !initial.accounts.some((account) => account.id === options.accountId && !account.archived)) throw new RequestError('NOT_FOUND', 'Account not found.', 404);
    const accounts = initial.accounts.filter(account => account.kind === 'evm' && !account.archived && account.source === 'debank').sort((left, right) => left.id.localeCompare(right.id));
    // The low cursor bit reserves a browser turn so failing quotes cannot starve wallets.
    const walletIndex = accounts.length ? Math.floor(cursor / 2) % accounts.length : 0;
    const targeted = initial.accounts.find(account => account.id === options.accountId);
    const credentials = config.binance?.ownerId === ownerId ? config.binance : undefined;
    const canSyncBinance = trigger !== 'open' && (!targeted || targeted.source === 'binance');
    let binanceJob: Promise<Awaited<ReturnType<typeof fetchBinanceBalances>> | null> | undefined;
    let exchange: ReturnType<typeof binanceAccount>;
    if (canSyncBinance && (credentials || targeted?.source === 'binance')) {
      try {
        if (!credentials) throw new SourceError('binance_not_configured');
        exchange = binanceAccount(initial);
        if (!exchange?.archived && await rpc<boolean>('claim_binance_refresh', { p_owner_id: ownerId, p_manual: trigger === 'manual' })) {
          binanceJob = fetchBinanceBalances(credentials, budgeted(transport, 18_000)).catch(error => {
            errors.push({ source: 'binance', accountId: exchange?.id, code: error instanceof SourceError ? error.code : 'binance_unavailable',
              retryAfter: error instanceof SourceError ? error.retryAfter : null });
            return null;
          });
        } else if (targeted) {
          deferred = true;
          errors.push({ source: 'binance', accountId: targeted.id, code: 'binance_sync_deferred' });
        }
      } catch (error) {
        if (!(error instanceof SourceError)) throw error;
        errors.push({ source: 'binance', accountId: targeted?.id, code: error.code });
      }
    }
    const browserTurn = accounts.length > 0 && cursor % 2 === 1 && trigger !== 'open';
    const activeAccounts = new Set(initial.accounts.filter(account => !account.archived).map(account => account.id));
    const held = new Set(initial.positions.filter(position => !position.closed && position.valuationMode === 'market'
      && activeAccounts.has(position.accountId) && position.quantity !== null && new Decimal(position.quantity).gt(0)).map(position => position.instrumentId));
    const fetchedAt = new Map(initial.quotes.map(quote => [quote.instrumentId, Date.parse(quote.fetchedAt) || 0]));
    // Scheduled prices refresh once per clock hour, from hh:00; a manual refresh takes everything older than a minute.
    const hourStart = Math.floor(Date.now() / 3_600_000) * 3_600_000;
    const quoteDue = (id: string) => trigger === 'manual' ? Date.now() - (fetchedAt.get(id) ?? 0) >= 60_000 : (fetchedAt.get(id) ?? 0) < hourStart;
    // Every held ticker in one run, oldest first; only the request budget below limits it.
    const stocks = options.accountId || browserTurn ? [] : [...new Map(initial.instruments.filter(instrument => held.has(instrument.id) && instrument.provider === 'yahoo'
      && instrument.providerId && instrument.id === `yahoo:${instrument.providerId}` && (instrument.assetType === 'equity' || instrument.assetType === 'fund')
      && quoteDue(instrument.id))
      .map(instrument => [instrument.providerId!, instrument])).values()]
      .sort((left, right) => (fetchedAt.get(left.id) ?? 0) - (fetchedAt.get(right.id) ?? 0));
    // Held DefiLlama tokens and DeBank-valued wallet tokens that may now have a market price, in one hourly request.
    const cryptoHeld = options.accountId || browserTurn ? [] : [...new Map([...initial.instruments.filter(instrument => held.has(instrument.id) && instrument.provider === 'defillama'),
      ...walletPriceCandidates(initial)].map(instrument => [instrument.id, instrument])).values()];
    const cryptoDue = cryptoHeld.length > 0 && (trigger === 'manual'
      ? cryptoHeld.some(instrument => quoteDue(instrument.id))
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
      } catch (error) { errors.push({ source: 'fx', code: error instanceof SourceError ? error.code : 'fx_unavailable', retryAfter: error instanceof SourceError ? error.retryAfter : null }); }
    })(), stocks.length > 0 && (async () => {
      const budget = AbortSignal.timeout(20_000);
      const stockTransport: typeof fetch = (input, init) => transport(input, { ...init, signal: AbortSignal.any(init?.signal ? [budget, init.signal] : [budget]) });
      for (let offset = 0; offset < stocks.length && !budget.aborted; offset += 4) {
        await Promise.all(stocks.slice(offset, offset + 4).map(async instrument => {
          try {
            const fetched = await fetchStock(instrument.providerId!, stockTransport);
            const result = stockQuoteForPortfolio(fetched, initial);
            if (result.quote !== fetched.quote) return;
            await rpc('store_quotes', { p_quotes: [result.quote], p_instruments: [result.instrument] });
            changed = true;
          } catch (error) {
            errors.push({ source: 'equity', symbol: instrument.symbol, code: error instanceof SourceError ? error.code : 'stock_unavailable', retryAfter: error instanceof SourceError ? error.retryAfter : null });
          }
        }));
      }
    })(), cryptoDue && (async () => {
      try { fetched.crypto = await fetchCryptoPrices(cryptoHeld, budgeted(transport, 20_000)); }
      catch (error) { errors.push({ source: 'crypto', code: error instanceof SourceError ? error.code : 'crypto_unavailable', retryAfter: error instanceof SourceError ? error.retryAfter : null }); }
    })()]);
    const state = await rpc<StoredPortfolio>('get_portfolio', { p_owner_id: ownerId });
    if (fetched.crypto && (await storeWalletPrices(state, fetched.crypto, { bump: true })).changed) changed = true;
    if (fetched.crypto || stocks.length) await backfillPrices(state);
    const observations: Observation[] = [];
    const account = options.accountId ? initial.accounts.find((row) => row.id === options.accountId) : accounts[walletIndex];
    if (binanceJob) {
      const balances = await binanceJob;
      const retryAfter = errors.find(error => error.source === 'binance' && error.retryAfter)?.retryAfter;
      if (retryAfter) await rpc('claim_binance_refresh', { p_owner_id: ownerId, p_manual: false, p_retry_after: retryAfter });
      const current = state.accounts.find(row => row.id === exchange?.id);
      if (balances && (exchange ? current?.version === exchange.version : binanceAccount(state) === undefined)) {
        const prospective = structuredClone(state);
        const { observation, instruments } = applyBinanceBalances(prospective, ownerId,
          prospective.accounts.find(row => row.id === current?.id), balances, new Date().toISOString());
        let quotes: Awaited<ReturnType<typeof fetchBinanceQuotes>> = [];
        const remaining = INVOCATION_BUDGET_MS - (Date.now() - startedAt);
        try {
          if (remaining > 3_000) quotes = await fetchBinanceQuotes(instruments, budgeted(transport, Math.min(8_000, remaining - 2_000)));
        } catch (error) {
          if (error instanceof SourceError && error.code === 'binance_rate_limited' && error.retryAfter) {
            await rpc('claim_binance_refresh', { p_owner_id: ownerId, p_manual: false, p_retry_after: error.retryAfter });
          }
          errors.push({ source: 'binance', accountId: observation.accountId, code: 'binance_prices_unavailable' });
        }
        if (instruments.length) await rpc('store_quotes', { p_quotes: quotes, p_instruments: instruments });
        state.accounts = prospective.accounts;
        state.positions = prospective.positions;
        state.observations = prospective.observations;
        state.instruments = [...new Map([...state.instruments, ...instruments].map(item => [item.id, item])).values()];
        state.quotes = [...new Map([...state.quotes, ...quotes].map(item => [item.id, item])).values()];
        observations.push(observation);
        changed = true;
      } else if (balances) errors.push({ source: 'binance', accountId: exchange?.id, code: 'binance_account_changed' });
    }
    if (!binanceJob && !fxClaimed && !stocks.length && !cryptoDue && account && account.source !== 'binance' && trigger !== 'open') {
      if (account.source === 'debank') cursor = walletIndex * 2;
      if (account.source !== 'debank') errors.push({ source: 'debank', accountId: account.id, code: 'manual_confirmation_required' });
      else if (!config.debankImportVerified || !config.cloudflareAccountId || !config.cloudflareApiToken) errors.push({ source: 'debank', accountId: account.id, code: 'source_unverified' });
      else {
        const nextWalletCursor = (accounts.findIndex(row => row.id === account.id) + 1) * 2;
        const attempt = await rpc<{ status: string; attemptId: string; nextAvailableAt?: string; reason?: string }>('reserve_browser_attempt', { p_run_id: lease.runId, p_lease_token: lease.leaseToken, p_account_id: account.id });
        if (attempt.status !== 'acquired') {
          deferred = true;
          nextAvailableAt = attempt.nextAvailableAt;
          errors.push({ source: 'debank', accountId: account.id, code: attempt.reason ?? 'quota_deferred', retryAfter: attempt.nextAvailableAt });
          if (attempt.reason === 'frequency') cursor = nextWalletCursor;
        } else {
          const result = await fetchDeBank(account.address!, { cloudflareAccountId: config.cloudflareAccountId, apiToken: config.cloudflareApiToken, fetchImpl: transport });
          const valid = (result.status === 'ok' || result.status === 'partial') && result.total_usd !== null;
          await rpc('finish_browser_attempt', { p_attempt_id: attempt.attemptId, p_run_id: lease.runId, p_lease_token: lease.leaseToken, p_measured_seconds: result.browser_ms_used === null ? null : result.browser_ms_used / 1000, p_outcome: result.quota_uncertain ? 'unknown' : valid ? 'success' : 'error', p_error: result.error_code, p_retry_after: result.retry_after });
          const current = state.accounts.find((row) => row.id === account.id);
          const olderSource = result.source_updated_at !== null && current?.totalObservedAt !== null && current?.totalObservedAt !== undefined && Date.parse(result.source_updated_at) < Date.parse(current.totalObservedAt);
          if (valid && !olderSource && current && !current.archived && current.source === 'debank' && current.version === account.version) {
            const observation: Observation = { id: crypto.randomUUID(), ownerId, accountId: account.id, positionId: null, source: 'debank', observedAt: result.fetched_at, fetchedAt: result.fetched_at, sourceAge: result.source_age, parserVersion: result.parser_version, totalValueUsd: result.total_usd, detailComplete: result.detail_complete, precision: result.precision ?? undefined, roundingErrorUsd: result.total_rounding_error_usd };
            const stale = debankObservationStale(observation, result.fetched_at);
            observations.push(observation);
            state.observations.push(observation);
            // Positions are valued by amount and market price; the DeBank total stays as the reference the remainder is measured against.
            Object.assign(current, { valuationMode: 'detailed', totalValueUsd: result.total_usd, totalObservedAt: result.source_updated_at, observationId: observation.id, detailComplete: result.detail_complete, stale, version: current.version + 1 });
            const ids = new Set<string>();
            for (const detail of result.positions) {
              const hash = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${ownerId}:${account.id}:${detail.source_id}`))), (byte) => byte.toString(16).padStart(2, '0')).join('');
              const id = `${hash.slice(0, 8)}-${hash.slice(8, 12)}-5${hash.slice(13, 16)}-a${hash.slice(17, 20)}-${hash.slice(20, 32)}`;
              ids.add(id);
              const index = state.positions.findIndex((position) => position.id === id);
              const value = new Decimal(detail.value_usd);
              const identified = detail.chain_id && (detail.contract_address || detail.native);
              const position: Position = { id, ownerId, accountId: account.id, instrumentId: null, name: identified || detail.protocol ? detail.name : 'Unidentified crypto position', assetType: 'crypto', kind: identified && !detail.protocol ? 'standard' : 'defi', direction: value.isNegative() ? 'liability' : 'asset', quantity: detail.quantity, valuationMode: 'manual_total', currency: 'USD', manualUnitPrice: null, manualTotalValue: value.abs().toFixed(), chainId: detail.chain_id, protocol: detail.protocol, pool: detail.pool ?? null, observedAt: observation.observedAt, priceObservedAt: result.source_updated_at, observationId: observation.id, source: 'debank', stale, note: '', unlockAt: null, locked: Boolean(detail.protocol) && lockedByLabel(detail.pool), withdrawalRestriction: '', closed: false, version: index < 0 ? 1 : state.positions[index].version + 1 };
              position.iconUrl = detail.icon_url;
              position.protocolIconUrl = detail.protocol_icon_url;
              if (identified) position.privateInstrument = { id: detail.source_id, assetType: 'crypto', name: detail.name, symbol: detail.symbol ?? '', currency: 'USD', quoteUnitFactor: '1', provider: 'DeBank', providerId: detail.source_id, exchange: null, isin: null, chainId: detail.chain_id, contractAddress: detail.contract_address, native: detail.native, iconUrl: detail.icon_url };
              if (index < 0) state.positions.push(position); else state.positions[index] = position;
            }
            for (const position of state.positions) {
              if (position.accountId !== account.id || position.source !== 'debank' || ids.has(position.id)) continue;
              // A position missing from the page is gone; whatever DeBank still counts without a row stays in the wallet remainder.
              if (!position.stale || !position.closed) Object.assign(position, { stale: true, closed: true, version: position.version + 1 });
            }
            // Amounts come from this sync; prices from the market, checked against DeBank's own value of each holding.
            const remaining = INVOCATION_BUDGET_MS - (Date.now() - startedAt);
            const tokens = [...new Map(state.positions.filter(position => position.accountId === account.id && !position.closed && position.observationId === observation.id)
              .flatMap(position => { const instrument = walletInstrument(position, state.instruments); return instrument?.provider === 'defillama' ? [[instrument.id, instrument] as const] : []; })).values()];
            let prices: FetchedPrices = new Map();
            if (tokens.length && remaining > 3_000) {
              try { prices = await fetchCryptoPrices(tokens, budgeted(transport, Math.min(15_000, remaining))); }
              catch (error) { errors.push({ source: 'crypto', code: error instanceof SourceError ? error.code : 'crypto_unavailable', retryAfter: error instanceof SourceError ? error.retryAfter : null }); }
            }
            const priced = await storeWalletPrices(state, prices, { accountId: account.id, bump: false });
            for (const mismatch of priced.mismatches) errors.push({ source: 'crypto', accountId: account.id, symbol: mismatch.symbol, code: 'price_mismatch' });
            changed = true;
            // Rounding and folded dust are expected; only a breakdown that misses the total is worth reporting.
            if (result.reconciliation_warning) errors.push({ source: 'debank', accountId: account.id, code: 'details_incomplete' });
          } else errors.push({ source: 'debank', accountId: account.id, code: olderSource ? 'older_source_observation' : valid ? 'account_changed' : result.error_code ?? result.status });
          cursor = nextWalletCursor;
        }
      }
    }
    if (changed || options.dailyDue) {
      const now = new Date().toISOString();
      const key = options.dailyDue ? `daily:${ownerId}:${now.slice(0, 10)}` : `refresh:${lease.runId}`;
      const snapshot = createSnapshot(state, { id: crypto.randomUUID(), ownerId, timestamp: now, reason: options.dailyDue ? 'daily' : 'refresh', idempotencyKey: key, previous: state.snapshots.at(-1), detailed: Boolean(options.dailyDue) });
      if (!changed) snapshot.carryOnly = true;
      await rpc('commit_portfolio', { p_owner_id: ownerId, p_expected_version: state.version, p_idempotency_key: key, p_state: state, p_snapshot: snapshot, p_action: options.dailyDue ? 'daily' : 'refresh', p_observations: observations });
    }
    const status = deferred ? 'deferred' : errors.length ? 'partial' : 'success';
    await rpc('finish_refresh', { p_run_id: lease.runId, p_lease_token: lease.leaseToken, p_status: status, p_errors: described(errors), p_cursor: cursor });
    return { status: status === 'success' ? 'complete' : status, runId: lease.runId, errors: described(errors), nextAvailableAt };
  } catch (error) {
    if (!(error instanceof RequestError)) console.error('Refresh failed', error);
    await rpc('finish_refresh', { p_run_id: lease.runId, p_lease_token: lease.leaseToken, p_status: 'error', p_errors: described([...errors, { source: 'coordinator', code: error instanceof RequestError ? error.code : 'refresh_failed' }]), p_cursor: cursor });
    throw error;
  }
}

/** Each problem with its explanation, which the app's refresh log and agents show as is. */
const described = <T extends RefreshProblem>(problems: T[]) => problems.map(problem => ({ ...problem, message: refreshProblemMessage(problem) }));
