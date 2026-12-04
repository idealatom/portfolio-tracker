import { describe, expect, it } from 'vitest';
import type { Snapshot, ValuedItem } from '../../src/lib/domain/types.ts';
import { valuationIntervals } from '../../src/lib/domain/valuation-changes.ts';

const item = (key: string, valueUsd: string, overrides: Partial<ValuedItem> = {}) => ({
  key, valueUsd, quantity: '10', unitPrice: '10', quoteUnitFactor: '1', fxRate: '1', currency: 'USD', instrumentKey: key,
  kind: 'position', source: 'market', includedInTotal: true, direction: 'asset', stale: false,
  observedAt: '2026-01-01T00:00:00Z', ...overrides
}) as ValuedItem;

const point = (day: number, valueUsd: string, items?: ValuedItem[], correction?: Snapshot['correction']) => ({
  timestamp: `2026-01-0${day}T00:00:00Z`, valueUsd, detailed: !!items, items: items ?? [], correction
}) as Snapshot;

describe('valuation intervals', () => {
  it('attributes price and balance legs without counting either twice, alongside manual entries', () => {
    const old = point(1, '100', [item('coin', '100')]);
    const next = point(3, '230', [item('coin', '180', { quantity: '15', unitPrice: '12' }),
      item('property', '50', { source: 'manual' })]);
    expect(valuationIntervals([old, point(2, '140'), next])).toEqual([{
      from: old.timestamp, to: next.timestamp, total: '130',
      amounts: { prices: '20', manual: '50', balances: '60', corrections: '0', unattributed: '0' }
    }]);
  });

  it('separates FX from a hand-entered valuation updated in the same interval', () => {
    const before = item('property', '100', { source: 'manual', currency: 'EUR' });
    const after = { ...before, valueUsd: '132', fxRate: '1.1', observedAt: '2026-01-02T00:00:00Z' };
    expect(valuationIntervals([point(1, '100', [before]), point(2, '132', [after])])[0].amounts)
      .toEqual({ prices: '10', manual: '22', balances: '0', corrections: '0', unattributed: '0' });
  });

  it('keeps stale or missing inputs unattributed and attributes only the recorded correction amount', () => {
    const old = point(1, '100', [item('stale', '100', { stale: true })]);
    const next = point(2, '80', [item('stale', '80', { stale: true })]);
    const correction = point(3, '10', undefined, { label: 'Duplicate removed', effectiveAt: old.timestamp, amountUsd: '-80' });
    const tail = point(4, '15');
    expect(valuationIntervals([old, next, correction, tail]).map(row => row.amounts)).toEqual([
      { prices: '0', manual: '0', balances: '0', corrections: '0', unattributed: '-20' },
      { prices: '0', manual: '0', balances: '0', corrections: '-80', unattributed: '10' },
      { prices: '0', manual: '0', balances: '0', corrections: '0', unattributed: '5' }
    ]);
  });
});
