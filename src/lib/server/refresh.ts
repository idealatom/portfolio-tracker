import { currencies } from '../catalog.ts';
import { createSnapshot, debankObservationStale, Decimal } from '../domain/index.ts';
import type { Observation, Position } from '../domain/types.ts';
import type { Rpc, ServerConfig, StoredPortfolio } from './api.ts';
import { fetchDeBank, fetchFx, SourceError } from './sources.ts';
import { RequestError } from '../shared/operations.ts';
import { fetchStock, stockQuoteForPortfolio } from './stocks.ts';

export async function runRefresh(ownerId: string, trigger: 'manual' | 'cron' | 'open', options: { accountId?: string; dailyDue?: boolean }, rpc: Rpc, config: ServerConfig, transport: typeof fetch = fetch): Promise<Record<string, unknown>> {
  const lease = await rpc<{ status: string; runId: string; leaseToken: string; cursor?: number; nextAvailableAt?: string }>('acquire_refresh', { p_owner_id: ownerId, p_trigger: trigger });
  if (lease.status !== 'acquired') return { status: lease.status, runId: lease.runId, nextAvailableAt: lease.nextAvailableAt };
  const errors: { source: string; code: string; accountId?: string; symbol?: string; retryAfter?: string | null }[] = [];
  let cursor = lease.cursor ?? 0;
  let changed = false;
  let nextAvailableAt: string | undefined;
  let deferred = false;
  try {
    const initial = await rpc<StoredPortfolio>('get_portfolio', { p_owner_id: ownerId });
    if (options.accountId && !initial.accounts.some((account) => account.id === options.accountId && !account.archived)) throw new RequestError('NOT_FOUND', 'Account not found.', 404);
    const accounts = initial.accounts.filter(account => account.kind === 'evm' && !account.archived && account.source === 'debank').sort((left, right) => left.id.localeCompare(right.id));
    // The low cursor bit reserves a browser turn so failing quotes cannot starve wallets.
    const walletIndex = accounts.length ? Math.floor(cursor / 2) % accounts.length : 0;
    const browserTurn = accounts.length > 0 && cursor % 2 === 1 && trigger !== 'open';
    const activeAccounts = new Set(initial.accounts.filter(account => !account.archived).map(account => account.id));
    const held = new Set(initial.positions.filter(position => !position.closed && position.valuationMode === 'market'
      && activeAccounts.has(position.accountId) && position.quantity !== null && new Decimal(position.quantity).gt(0)).map(position => position.instrumentId));
    const fetchedAt = new Map(initial.quotes.map(quote => [quote.instrumentId, Date.parse(quote.fetchedAt) || 0]));
    const stocks = options.accountId || browserTurn ? [] : [...new Map(initial.instruments.filter(instrument => held.has(instrument.id) && instrument.provider === 'yahoo'
      && instrument.providerId && instrument.id === `yahoo:${instrument.providerId}` && (instrument.assetType === 'equity' || instrument.assetType === 'fund')
      && Date.now() - (fetchedAt.get(instrument.id) ?? 0) >= (trigger === 'manual' ? 60_000 : 3_600_000))
      .map(instrument => [instrument.providerId!, instrument])).values()]
      .sort((left, right) => (fetchedAt.get(left.id) ?? 0) - (fetchedAt.get(right.id) ?? 0)).slice(0, 12);
    // Separate quote and browser invocations keep the complete scheduled request within its 70-second budget.
    const fxClaimed = !options.accountId && await rpc<boolean>('claim_quote_refresh', { p_source: 'fx' });
    if (stocks.length && accounts.length) cursor = walletIndex * 2 + 1;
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
    })()]);
    const state = await rpc<StoredPortfolio>('get_portfolio', { p_owner_id: ownerId });
    const observations: Observation[] = [];
    const account = options.accountId ? initial.accounts.find((row) => row.id === options.accountId) : accounts[walletIndex];
    if (!fxClaimed && !stocks.length && account && trigger !== 'open') {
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
            Object.assign(current, { valuationMode: 'account_total', totalValueUsd: result.total_usd, totalObservedAt: result.source_updated_at, observationId: observation.id, detailComplete: result.detail_complete, stale, version: current.version + 1 });
            const ids = new Set<string>();
            for (const detail of result.positions) {
              const hash = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${ownerId}:${account.id}:${detail.source_id}`))), (byte) => byte.toString(16).padStart(2, '0')).join('');
              const id = `${hash.slice(0, 8)}-${hash.slice(8, 12)}-5${hash.slice(13, 16)}-a${hash.slice(17, 20)}-${hash.slice(20, 32)}`;
              ids.add(id);
              const index = state.positions.findIndex((position) => position.id === id);
              const value = new Decimal(detail.value_usd);
              const identified = detail.chain_id && (detail.contract_address || detail.native);
              const position: Position = { id, ownerId, accountId: account.id, instrumentId: null, name: identified || detail.protocol ? detail.name : 'Unidentified crypto position', assetType: 'crypto', kind: identified && !detail.protocol ? 'standard' : 'defi', direction: value.isNegative() ? 'liability' : 'asset', quantity: detail.quantity, valuationMode: 'manual_total', currency: 'USD', manualUnitPrice: null, manualTotalValue: value.abs().toFixed(), chainId: detail.chain_id, protocol: detail.protocol, pool: detail.pool ?? null, observedAt: observation.observedAt, priceObservedAt: result.source_updated_at, observationId: observation.id, source: 'debank', stale, note: '', unlockAt: null, withdrawalRestriction: '', closed: false, version: index < 0 ? 1 : state.positions[index].version + 1 };
              position.iconUrl = detail.icon_url;
              position.protocolIconUrl = detail.protocol_icon_url;
              if (identified) position.privateInstrument = { id: detail.source_id, assetType: 'crypto', name: detail.name, symbol: detail.symbol ?? '', currency: 'USD', quoteUnitFactor: '1', provider: 'DeBank', providerId: detail.source_id, exchange: null, isin: null, chainId: detail.chain_id, contractAddress: detail.contract_address, native: detail.native, iconUrl: detail.icon_url };
              if (index < 0) state.positions.push(position); else state.positions[index] = position;
            }
            for (const position of state.positions) {
              if (position.accountId !== account.id || position.source !== 'debank' || ids.has(position.id)) continue;
              // When the visible rows add up to the source total, a missing position is gone, not hidden.
              const closed = result.detail_complete || !result.reconciliation_warning ? true : position.closed;
              if (!position.stale || position.closed !== closed) Object.assign(position, { stale: true, closed, version: position.version + 1 });
            }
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
    await rpc('finish_refresh', { p_run_id: lease.runId, p_lease_token: lease.leaseToken, p_status: status, p_errors: errors, p_cursor: cursor });
    return { status: status === 'success' ? 'complete' : status, runId: lease.runId, errors, nextAvailableAt };
  } catch (error) {
    await rpc('finish_refresh', { p_run_id: lease.runId, p_lease_token: lease.leaseToken, p_status: 'error', p_errors: [...errors, { source: 'coordinator', code: error instanceof RequestError ? error.code : 'refresh_failed' }], p_cursor: cursor });
    throw error;
  }
}
