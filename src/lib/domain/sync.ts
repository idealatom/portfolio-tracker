import { Decimal } from './decimal.ts';
import { newPosition, quoteIndex } from './records.ts';
import { isSynced } from './sync-sources.ts';
import type { Account, PortfolioData, Position } from './types.ts';
import { evaluatePortfolio } from './valuation.ts';

/** A synced position, now kept by hand from where its sync left it. */
function handOver(position: Position, hasQuote: boolean): Position {
  const { sourceValueUsd, ownitCostUsd, ownitFixedFeeUsd, ...kept } = position;
  const next: Position = { ...kept, source: 'manual', observationId: null, stale: false, version: position.version + 1 };
  // Transfer the net share count and its actual cost to the editable position.
  if (ownitCostUsd !== undefined && next.quantity && new Decimal(next.quantity).gt(0)) {
    const cost = new Decimal(ownitCostUsd);
    if (cost.gt(0)) next.entryPrice = cost.div(next.quantity).toFixed();
    next.feePercent = ownitFixedFeeUsd && cost.gt(0) ? new Decimal(ownitFixedFeeUsd).times(100).div(cost).toFixed() : '0';
  }
  // A token valued by its source while it had no market price keeps that value as a hand-entered total.
  if (position.valuationMode === 'market' && !hasQuote && sourceValueUsd !== undefined) {
    Object.assign(next, { valuationMode: 'manual_total', manualTotalValue: new Decimal(sourceValueUsd).abs().toFixed(), priceObservedAt: position.priceObservedAt ?? position.observedAt });
  }
  return next;
}

/**
 * The one rule for an account changing where its balances come from, applied to `state` in place. Turning a synced
 * account manual hands its open positions over to be kept by hand, from where the sync left them, and keeps whatever
 * the source counted beyond its rows as one more position, so the account's value carries on. Turning a sync on closes
 * the positions kept by hand: from then on the sync owns the account's balances.
 */
export function switchBalanceSource(state: PortfolioData, previous: Account, next: Account, now: string): void {
  if (previous.source === next.source) return;
  const open = (position: Position) => position.accountId === next.id && !position.closed;
  if (isSynced(previous)) {
    // The account was worth its rows plus what the source counted beyond them, whether valued by its rows or its total.
    const remainder = evaluatePortfolio(state, now).items.find(item => item.accountId === next.id && item.kind === 'unallocated');
    const quotes = quoteIndex(state.quotes);
    state.positions = state.positions.map(position => open(position) && position.source !== 'manual'
      ? handOver(position, !!position.instrumentId && !!quotes.market(position.instrumentId)) : position);
    // Valued by its positions from now on, the account takes the remainder as one more; one total already includes it.
    if (next.valuationMode === 'detailed' && remainder?.valueUsd && !new Decimal(remainder.valueUsd).isZero()) {
      const value = new Decimal(remainder.valueUsd);
      state.positions.push(newPosition({
        id: crypto.randomUUID(), ownerId: next.ownerId, accountId: next.id, name: remainder.name, assetType: 'crypto', kind: 'defi',
        direction: value.isNegative() ? 'liability' : 'asset', valuationMode: 'manual_total', manualTotalValue: value.abs().toFixed(),
        observedAt: remainder.observedAt ?? now, priceObservedAt: remainder.observedAt ?? now
      }));
    }
    // A sync's total and connection belong to the sync; an account valued by one total gets it from the form instead.
    delete next.binanceUid;
    delete next.ownitId;
    Object.assign(next, { observationId: null, detailComplete: false, stale: false });
    if (next.valuationMode === 'detailed') Object.assign(next, { totalValueUsd: null, totalObservedAt: null });
    return;
  }
  state.positions = state.positions.map(position => open(position) && position.source === 'manual' ? {
    ...position, closed: true, observedAt: now, version: position.version + 1,
    quantity: position.quantity === null ? null : '0', manualTotalValue: position.manualTotalValue === null ? null : '0'
  } : position);
}
