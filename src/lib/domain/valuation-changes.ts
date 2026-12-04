import { Decimal } from './decimal.ts';
import type { Snapshot, ValuedItem } from './types.ts';

export const changeKinds = ['prices', 'manual', 'balances', 'corrections', 'unattributed'] as const;
export type ChangeKind = typeof changeKinds[number];

export interface ValuationInterval {
  from: string;
  to: string;
  total: string;
  amounts: Record<ChangeKind, string>;
}

function valued(snapshot: Snapshot) {
  return new Map(snapshot.items.filter(item => item.includedInTotal).map(item => [item.key, item]));
}

function value(item?: ValuedItem) {
  return new Decimal(item?.valueUsd ?? 0);
}

function signedQuoteUsd(item: ValuedItem) {
  if (item.unitPrice === null || item.fxRate === null || item.quoteUnitFactor == null) return null;
  return new Decimal(item.unitPrice).times(item.fxRate).times(item.quoteUnitFactor).times(item.direction === 'liability' ? -1 : 1);
}

/** Compare detailed observations where available. Compact snapshots cannot explain changes in holdings. */
export function valuationIntervals(points: Snapshot[]): ValuationInterval[] {
  const anchors = points.filter((point, index) => index === 0 || index === points.length - 1 || point.detailed || point.correction);
  return anchors.slice(1).map((after, index) => {
    const before = anchors[index];
    const total = new Decimal(after.valueUsd).minus(before.valueUsd);
    const amounts = { prices: new Decimal(0), manual: new Decimal(0), balances: new Decimal(0), corrections: new Decimal(0), unattributed: new Decimal(0) };
    if (after.correction) {
      amounts.corrections = new Decimal(after.correction.amountUsd);
    } else if (before.detailed && after.detailed) {
      const old = valued(before), next = valued(after);
      for (const key of new Set([...old.keys(), ...next.keys()])) {
        const left = old.get(key), right = next.get(key);
        if (left?.valueUsd === null || right?.valueUsd === null) continue;
        const delta = value(right).minus(value(left));
        if (delta.isZero()) continue;
        if (!left || !right) {
          const item = (left ?? right)!;
          const kind = (item.balanceSource ?? item.source) === 'manual' ? 'manual' : 'balances';
          amounts[kind] = amounts[kind].plus(delta);
          continue;
        }
        if (left.currency !== right.currency || left.instrumentKey !== right.instrumentKey || left.source !== right.source
          || left.direction !== right.direction || left.kind !== right.kind) continue;
        if (left.source === 'manual') {
          const oldFx = new Decimal(left.fxRate ?? 0), nextFx = new Decimal(right.fxRate ?? 0);
          // Reprice the same manual amount at the new FX rate before attributing any recorded edit.
          const fx = oldFx.gt(0) && nextFx.gt(0) ? value(left).times(nextFx.div(oldFx).minus(1)) : new Decimal(0);
          amounts.prices = amounts.prices.plus(fx);
          if (left.observedAt !== right.observedAt) amounts.manual = amounts.manual.plus(delta.minus(fx));
          continue;
        }
        if (left.stale || right.stale) continue;
        if (left.source === 'market' && left.quantity !== null && right.quantity !== null) {
          const oldPrice = signedQuoteUsd(left), newPrice = signedQuoteUsd(right);
          if (!oldPrice || !newPrice) continue;
          // Use the quote to keep changes in fees or other valuation adjustments out of both legs.
          const priceChange = newPrice.minus(oldPrice).times(left.quantity);
          const quantityChange = new Decimal(right.quantity).minus(left.quantity).times(newPrice);
          amounts.prices = amounts.prices.plus(priceChange);
          const kind = right.balanceSource === 'manual' ? 'manual' : 'balances';
          amounts[kind] = amounts[kind].plus(quantityChange);
        }
      }
    }
    amounts.unattributed = total.minus(amounts.prices).minus(amounts.manual).minus(amounts.balances).minus(amounts.corrections);
    return { from: before.timestamp, to: after.timestamp, total: total.toFixed(),
      amounts: { prices: amounts.prices.toFixed(), manual: amounts.manual.toFixed(), balances: amounts.balances.toFixed(),
        corrections: amounts.corrections.toFixed(), unattributed: amounts.unattributed.toFixed() } };
  });
}
