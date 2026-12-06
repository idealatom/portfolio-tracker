import type { PortfolioData, Snapshot } from './types.ts';
import { layerHoldings, layerValues } from './layers.ts';
import { Decimal } from './decimal.ts';
import { evaluatePortfolio, groupValuation } from './valuation.ts';
import { fingerprint as hashOf } from './records.ts';

export function createSnapshot(data: PortfolioData, options: { id: string; ownerId: string; timestamp: string; reason: Snapshot['reason']; idempotencyKey: string; previous?: Snapshot; detailed?: boolean }): Snapshot {
  const valuation = evaluatePortfolio(data, options.timestamp);
  const { previous, detailed = true, ...fields } = options;
  const fingerprint = (items: Snapshot['items']) => {
    const observations = items.filter(item => item.includedInTotal || item.includedInAllocation)
      .map(item => [item.key, item.observedAt, item.priceObservedAt, item.fxObservedAt ?? null, item.valueUsd])
      .sort((a, b) => String(a[0]).localeCompare(String(b[0])));
    return hashOf(observations);
  };
  const observationFingerprint = fingerprint(valuation.items);
  const basis = layerHoldings(valuation.items);
  return structuredClone({ ...valuation, ...fields, calculationVersion: '1', detailed,
    layerHoldings: basis, layers: layerValues(basis),
    items: detailed ? valuation.items : [],
    summaries: { accounts: groupValuation(valuation, 'account'), categories: groupValuation(valuation, 'category') },
    observationFingerprint,
    carryOnly: previous !== undefined && valuation.compositionKey === previous.compositionKey && observationFingerprint === (previous.observationFingerprint ?? fingerprint(previous.items)) });
}

export function compareSnapshots(start: Snapshot, end: Snapshot) {
  const change = new Decimal(end.valueUsd).minus(start.valueUsd);
  const compositionChanged = start.compositionKey !== end.compositionKey;
  return { changeUsd: change.toFixed(), changePercent: !compositionChanged && start.quality !== 'partial' && end.quality !== 'partial' && new Decimal(start.valueUsd).gt(0)
    ? change.dividedBy(start.valueUsd).times(100).toFixed() : null,
    compositionChanged, startAt: start.timestamp, endAt: end.timestamp };
}
