import { describe, expect, it } from 'vitest';
import { checkDates, checksumAddress, fingerprint, mergeQuotes, newPosition, pricingChanged, quoteIndex } from '../../src/lib/domain/index.ts';
import type { Quote } from '../../src/lib/domain/types.ts';

const quote = (id: string, observedAt: string, fields: Partial<Quote> = {}): Quote => ({
  id, instrumentId: 'btc', currency: 'USD', price: '1', kind: 'delayed', source: 'test', observedAt, fetchedAt: observedAt, dataDate: null, stale: false, ...fields
});

describe('quotes', () => {
  it('finds the latest market quote per instrument and rate per currency, keeping the first of equal times', () => {
    const quotes = [
      quote('old', '2026-11-01T00:00:00.000Z'), quote('new', '2026-11-02T00:00:00.000Z'), quote('same', '2026-11-02T00:00:00.000Z'),
      quote('fx:EUR', '2026-11-01T00:00:00.000Z', { instrumentId: null, kind: 'fx', currency: 'EUR' }),
      quote('fx:EUR:2', '2026-11-03T00:00:00.000Z', { instrumentId: null, kind: 'fx', currency: 'EUR' })
    ];
    const index = quoteIndex(quotes);
    expect(index.market('btc')?.id).toBe('new');
    expect(index.fx('EUR')?.id).toBe('fx:EUR:2');
    expect(index.market('eth')).toBeUndefined();
  });

  it('merges by ID and keeps a saved quote only when it was observed later', () => {
    const saved = [quote('a', '2026-11-02T00:00:00.000Z'), quote('b', '2026-11-01T00:00:00.000Z')];
    const merged = mergeQuotes(saved, [quote('a', '2026-11-01T00:00:00.000Z'), quote('b', '2026-11-01T00:00:00.000Z', { price: '2' }), quote('c', '2026-11-01T00:00:00.000Z')]);
    expect(merged.map(row => [row.id, row.observedAt.slice(0, 10), row.price])).toEqual([['a', '2026-11-02', '1'], ['b', '2026-11-01', '2'], ['c', '2026-11-01', '1']]);
  });
});

describe('hashes', () => {
  it('fingerprints JSON with keccak-256 and writes EIP-55 addresses', () => {
    expect(fingerprint([])).toBe('0x518674ab2b227e5f11e9084f615d57663cde47bce1ba168b4c19c7ee22a73d70');
    expect(checksumAddress('0x5aaeb6053f3e94c9b9a09f33669435e7ef1beaed')).toBe('0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed');
  });
});

describe('position edits', () => {
  const saved = newPosition({ id: 'p', ownerId: 'o', accountId: 'a', name: 'Cash', quantity: '10', observedAt: '2026-11-01T00:00:00.000Z', priceObservedAt: null, stale: true });
  const now = '2026-11-18T00:00:00.000Z';

  it('keeps the last check of an edit that leaves the value alone', () => {
    expect(checkDates(saved, { unchanged: true, pricingChanged: false, checkedAt: now })).toEqual({ observedAt: saved.observedAt, priceObservedAt: null, stale: true });
  });

  it('checks a changed balance now and keeps the price date unless pricing changed', () => {
    expect(checkDates(saved, { unchanged: false, pricingChanged: false, checkedAt: now })).toEqual({ observedAt: now, priceObservedAt: saved.observedAt, stale: false });
    expect(checkDates(saved, { unchanged: false, pricingChanged: true, checkedAt: now })).toEqual({ observedAt: now, priceObservedAt: now, stale: false });
    expect(checkDates(undefined, { unchanged: true, pricingChanged: false, checkedAt: now })).toEqual({ observedAt: now, priceObservedAt: now, stale: false });
  });

  it('counts a new instrument, hand-entered price or fallback entry price as a pricing change', () => {
    expect(pricingChanged(saved, saved, false)).toBe(false);
    expect(pricingChanged(saved, undefined, false)).toBe(true);
    expect(pricingChanged(saved, saved, true)).toBe(true);
    expect(pricingChanged({ ...saved, currency: 'EUR' }, saved, false)).toBe(true);
    const unlisted = { ...saved, valuationMode: 'market' as const, entryPrice: '1' };
    expect(pricingChanged({ ...unlisted, entryPrice: '2' }, unlisted, false)).toBe(true);
  });
});
