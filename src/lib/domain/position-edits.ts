import type { Position } from './types.ts';

/**
 * Whether an edit changes how a position is priced: its instrument identity, its hand-entered price, total, currency or
 * valuation mode, or the entry price that a market position without a listing is valued at. A new position always is.
 */
export function pricingChanged(next: Position, previous: Position | undefined, identityChanged: boolean): boolean {
  return !previous || identityChanged || (['manualUnitPrice', 'manualTotalValue', 'currency', 'valuationMode'] as const).some(field => next[field] !== previous[field])
    || (next.valuationMode === 'market' && !next.instrumentId && next.entryPrice !== previous.entryPrice);
}

/**
 * When a saved position was last checked. An edit that leaves its value alone keeps the dates and freshness of its last
 * check; any other counts the balance as checked at `checkedAt`, and the price too when the edit changed it.
 */
export function checkDates(previous: Position | undefined, edit: { unchanged: boolean; pricingChanged: boolean; checkedAt: string }): Pick<Position, 'observedAt' | 'priceObservedAt' | 'stale'> {
  const unchanged = !!previous && edit.unchanged;
  const observedAt = unchanged ? previous.observedAt : edit.checkedAt;
  return {
    observedAt,
    stale: unchanged ? previous.stale : false,
    priceObservedAt: !previous || edit.pricingChanged ? observedAt : previous.priceObservedAt ?? (unchanged ? null : previous.observedAt)
  };
}
