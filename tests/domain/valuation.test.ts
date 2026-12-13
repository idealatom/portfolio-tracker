import { attributeHistory, chartLayerOrder, chartLayerStack, chartLayerValues, layerExtent, layerSelection, layers, snapshotLayers } from '../../src/lib/domain/layers';
import type { Snapshot } from '../../src/lib/domain/types';
import { describe, expect, it } from 'vitest';
import { evaluatePortfolio, groupValuation, normalizeFx, reconciliationTolerance, unitemizedRemainder } from '../../src/lib/domain/valuation';
import { compareSnapshots, createSnapshot } from '../../src/lib/domain/history';
import { Decimal } from '../../src/lib/domain/decimal';
import type { Account, Instrument, PortfolioData, Position, Quote } from '../../src/lib/domain/types';

const now = '2026-10-09T00:10:00.000Z';
const account: Account = { id: 'a', ownerId: 'u', name: 'Main', kind: 'broker', address: null, valuationMode: 'detailed', source: 'manual', totalValueUsd: null, totalObservedAt: null, observationId: null, detailComplete: false, stale: false, archived: false, version: 1 };
const instrument: Instrument = { id: 'i', assetType: 'equity', name: 'Stock', symbol: 'ABC', currency: 'USD', quoteUnitFactor: '1', provider: 'manual', providerId: 'ABC', exchange: 'XNAS', isin: null, chainId: null, contractAddress: null, native: false, iconUrl: null };
const position: Position = { id: 'p', ownerId: 'u', accountId: 'a', instrumentId: 'i', name: 'Stock', assetType: 'equity', kind: 'standard', direction: 'asset', quantity: '10', valuationMode: 'manual_price', currency: 'USD', manualUnitPrice: '50', manualTotalValue: null, chainId: null, protocol: null, pool: null, observedAt: now, priceObservedAt: now, observationId: null, source: 'manual', stale: false, note: '', unlockAt: null, withdrawalRestriction: '', closed: false, version: 1 };
const state = (positions: Position[] = [position]): PortfolioData => structuredClone({ accounts: [account], positions, instruments: [instrument], quotes: [], observations: [], snapshots: [], settings: { timezone: 'UTC', observationStartedAt: now } });
const fx = (currency: string, price: string): Quote => ({ id: currency, instrumentId: null, currency, price, kind: 'fx', source: 'Frankfurter', observedAt: now, fetchedAt: now, dataDate: '2026-10-08', stale: false });

describe('portfolio valuation', () => {
  it('groups independent assets by availability without treating debt as spendable capital', () => {
    const base: Position = { ...position, instrumentId: null, assetType: 'other', quantity: null, valuationMode: 'manual_total', manualUnitPrice: null, manualTotalValue: '200' };
    const data = state([
      base,
      { ...base, id: 'dated', manualTotalValue: '300', unlockAt: '2026-10-10T00:00:00Z' },
      { ...base, id: 'undated', manualTotalValue: '100', locked: true },
      { ...base, id: 'expired', manualTotalValue: '50', locked: true, unlockAt: now },
      { ...base, id: 'debt', manualTotalValue: '40', direction: 'liability' },
      { ...base, id: 'missing', currency: 'EUR' },
      { ...base, id: 'closed', closed: true, locked: true }
    ]);
    const value = evaluatePortfolio(data, now);
    expect(value.valueUsd).toBe('610');
    const groups = groupValuation(value, 'availability');
    expect(groups).toEqual(expect.arrayContaining([
      expect.objectContaining({ key: 'available', valueUsd: '250', missingCount: 1 }),
      expect.objectContaining({ key: 'locked', valueUsd: '400', missingCount: 0 })
    ]));
    expect(groups).toHaveLength(2);
    const unlocked = evaluatePortfolio(data, '2026-10-10T00:00:00Z');
    expect(groupValuation(unlocked, 'availability')).toEqual(expect.arrayContaining([
      expect.objectContaining({ key: 'available', valueUsd: '550' }),
      expect.objectContaining({ key: 'locked', valueUsd: '100' })
    ]));
  });

  it('groups by a key function, such as each holding’s jurisdiction', () => {
    const data = state([position, { ...position, id: 'own', manualUnitPrice: '20' }, { ...position, id: 'other', manualUnitPrice: '30' }]);
    const jurisdictions: Record<string, string> = { p: 'FR', own: 'PT', other: 'FR' };
    const groups = groupValuation(evaluatePortfolio(data, now), item => jurisdictions[item.positionId!]);
    expect(groups).toEqual([
      expect.objectContaining({ key: 'FR', label: 'FR', valueUsd: '800', sharePercent: '80' }),
      expect.objectContaining({ key: 'PT', label: 'PT', valueUsd: '200', sharePercent: '20' })
    ]);
  });

  it('keeps an unclassified wallet total unknown and never counts its detail positions twice', () => {
    const data = state([{ ...position, quantity: '1', manualUnitPrice: '80', locked: true, observationId: 'current' }]);
    data.accounts = [{ ...account, kind: 'evm', valuationMode: 'account_total', totalValueUsd: '100', totalObservedAt: now, observationId: 'current' }];
    const groups = groupValuation(evaluatePortfolio(data, now), 'availability');
    expect(groups).toEqual([expect.objectContaining({ key: 'unknown', valueUsd: '100', missingCount: 0 })]);
    data.accounts[0].archived = true;
    expect(groupValuation(evaluatePortfolio(data, now), 'availability')).toEqual([]);
  });

  it('calculates availability percentages from assets rather than assets minus debt', () => {
    const data = state([{ ...position, quantity: '2' }, { ...position, id: 'debt', quantity: '1', direction: 'liability' }]);
    expect(groupValuation(evaluatePortfolio(data, now), 'availability')).toEqual([
      expect.objectContaining({ key: 'available', valueUsd: '100', sharePercent: '100' })
    ]);
  });

  it('converts market unit prices to the chosen holding currency without changing USD value', () => {
    const data = state([{ ...position, valuationMode: 'market', currency: 'EUR', quantity: '2' }]);
    data.instruments = [{ ...instrument, currency: 'GBP', quoteUnitFactor: '0.01' }];
    data.quotes = [{ ...fx('GBP', '200'), kind: 'delayed', instrumentId: 'i' }, fx('GBP', '1.25'), fx('EUR', '1.10')];
    const valued = evaluatePortfolio(data, now);
    expect(valued.valueUsd).toBe('5');
    expect(valued.items[0].currency).toBe('EUR');
    expect(new Decimal(valued.items[0].unitPrice!).times(valued.items[0].quoteUnitFactor!).times(valued.items[0].fxRate!).toFixed(10)).toBe('2.5000000000');
  });
  it('rejects zero FX rates in both conversion directions', () => {
    expect(() => normalizeFx('0', 'usd_per_currency')).toThrow();
    expect(() => normalizeFx('0', 'currency_per_usd')).toThrow();
  });
  it('retains USD valuation when only the selected display currency lacks an FX quote', () => {
    const data = state([{ ...position, valuationMode: 'market', currency: 'EUR', quantity: '2' }]);
    data.quotes = [{ ...fx('USD', '100'), kind: 'delayed', instrumentId: 'i' }];
    const valued = evaluatePortfolio(data, now);
    expect(valued.valueUsd).toBe('200');
    expect(valued.quality).toBe('complete');
    expect(valued.items[0]).toMatchObject({ currency: 'EUR', unitPrice: null, fxRate: null });
  });
  it('values cash in its own currency and exact decimal stock holdings (A01/A02)', () => {
    const data = state([position, { ...position, id: 'usd', instrumentId: null, assetType: 'cash', valuationMode: 'fx', quantity: '1000', manualUnitPrice: null }, { ...position, id: 'eur', instrumentId: null, assetType: 'cash', currency: 'EUR', valuationMode: 'fx', quantity: '1000', manualUnitPrice: null }]);
    data.quotes.push(fx('EUR', '1.10'));
    expect(evaluatePortfolio(data, now).valueUsd).toBe('2600');
    data.positions = [{ ...data.positions[2], currency: 'THB', quantity: '3500' }];
    data.quotes = [fx('THB', normalizeFx('35', 'currency_per_usd'))];
    expect(evaluatePortfolio(data, now).valueUsd).toBe('100');
  });

  it('uses the market price for stablecoins, preserves precision, and shares quotes across accounts', () => {
    const data = state([{ ...position, assetType: 'crypto', quantity: '1000', valuationMode: 'market' }, { ...position, id: 'p2', accountId: 'b', assetType: 'crypto', quantity: '0.000000000000000001', valuationMode: 'market' }]);
    data.accounts.push({ ...account, id: 'b' });
    data.instruments = [{ ...instrument, assetType: 'crypto', provider: 'coingecko', providerId: 'usd-coin' }];
    data.quotes = [{ ...fx('USD', '0.97'), kind: 'realtime', instrumentId: 'i' }];
    expect(evaluatePortfolio(data, now).valueUsd).toBe('970.00000000000000000097');
  });

  it('does not count details or debt twice and allocates only matching observation details (A07/A09/A50)', () => {
    const data = state([{ ...position, id: 'wallet', name: 'Wallet', assetType: 'crypto', valuationMode: 'manual_total', manualTotalValue: '20', observationId: 'new' }, { ...position, id: 'aave', name: 'Aave', assetType: 'crypto', kind: 'defi', protocol: 'Aave', valuationMode: 'manual_total', manualTotalValue: '80', observationId: 'new', breakdown: { supplyUsd: '100', debtUsd: '20', rewardsUsd: null } }, { ...position, id: 'old', valuationMode: 'manual_total', manualTotalValue: '200', observationId: 'old' }]);
    data.accounts = [{ ...account, kind: 'evm', valuationMode: 'account_total', totalValueUsd: '100', totalObservedAt: now, observationId: 'new' }];
    let value = evaluatePortfolio(data, now);
    expect(value.valueUsd).toBe('100');
    expect(value.items.filter(p => p.includedInTotal)).toHaveLength(1);
    expect(groupValuation(value, 'protocol').map(x => x.valueUsd).sort()).toEqual(['20', '80']);
    expect(value.items.find(x => x.positionId === 'old')?.includedInAllocation).toBe(false);
    data.positions[1].manualTotalValue = '75';
    value = evaluatePortfolio(data, now);
    expect(value.items.find(x => x.kind === 'unallocated')?.valueUsd).toBe('5');
    expect(value.items.find(x => x.kind === 'unallocated')).toMatchObject({ name: 'Not itemized', category: 'crypto' });
    expect(value.valueUsd).toBe('100');
    data.accounts[0].valuationMode = 'detailed';
    data.positions = data.positions.slice(0, 2);
    expect(evaluatePortfolio(data, now).valueUsd).toBe('95');
  });

  it('keeps missing debt unknown and distinguishes true zero from no price (A13)', () => {
    const data = state([position, { ...position, id: 'debt', direction: 'liability', valuationMode: 'market', manualUnitPrice: null }]);
    let result = evaluatePortfolio(data, now);
    expect(result.quality).toBe('partial');
    expect(result.valueUsd).toBe('500');
    expect(result.valuedCount).toBe(1);
    expect(result.items[1].valueUsd).toBeNull();
    data.positions[1].quantity = '0';
    result = evaluatePortfolio(data, now);
    expect(result.quality).toBe('complete');
    expect(result.items[1].valueUsd).toBe('0');
    data.positions[0].manualUnitPrice = '0';
    expect(evaluatePortfolio(data, now).valueUsd).toBe('0');
  });

  it('keeps old quantity independent of fresh price and does not override private manual values', () => {
    const data = state([{ ...position, observedAt: '2020-01-01T00:00:00Z' }]);
    data.quotes = [{ ...fx('USD', '99'), kind: 'close', instrumentId: 'i' }];
    const result = evaluatePortfolio(data, now);
    expect(result.valueUsd).toBe('500');
    expect(result.quality).toBe('complete');
    expect(result.items[0].observedAt).toBe('2020-01-01T00:00:00Z');
    expect(result.items[0].priceObservedAt).toBe(now);
    data.positions[0].priceObservedAt = '2020-01-01T00:00:00Z';
    expect(evaluatePortfolio(data, now).quality).toBe('mixed');
  });

  it('supports quote units, liability sign once, and no net shares for negative values', () => {
    const data = state([{ ...position, direction: 'liability', currency: 'GBP', manualUnitPrice: '100' }]);
    data.instruments[0].quoteUnitFactor = '0.01';
    data.quotes.push(fx('GBP', '1.25'));
    const result = evaluatePortfolio(data, now);
    expect(result.valueUsd).toBe('-12.5');
    expect(result.liabilitiesUsd).toBe('12.5');
    expect(groupValuation(result, 'category')[0].sharePercent).toBeNull();
  });

  it('keeps unsupported FX unknown and latest-close price separate from old quantity', () => {
    const data = state([{ ...position, assetType: 'cash', instrumentId: null, valuationMode: 'fx', manualUnitPrice: null, currency: 'JPY' }]);
    expect(evaluatePortfolio(data, now)).toMatchObject({ valueUsd: '0', quality: 'partial', valuedCount: 0, totalCount: 1 });
    data.positions = [{ ...position, valuationMode: 'market', manualUnitPrice: null, observedAt: '2020-01-01T00:00:00Z' }];
    data.quotes = [{ ...fx('USD', '70'), kind: 'close', instrumentId: 'i', observedAt: '2026-10-08T20:00:00Z' }];
    expect(evaluatePortfolio(data, now)).toMatchObject({ valueUsd: '700', quality: 'complete' });
    expect(evaluatePortfolio(data, now).items[0]).toMatchObject({ priceKind: 'close', priceObservedAt: '2026-10-08T20:00:00Z', observedAt: '2020-01-01T00:00:00Z' });
  });

  it('never uses unconfirmed details as the allocation of an unrelated account total', () => {
    const data = state([{ ...position, valuationMode: 'manual_total', manualTotalValue: '80' }]);
    data.accounts = [{ ...account, kind: 'evm', valuationMode: 'account_total', totalValueUsd: '100', totalObservedAt: now }];
    const value = evaluatePortfolio(data, now);
    expect(value.items.find(item => item.positionId === position.id)?.includedInAllocation).toBe(false);
    expect(value.items.find(item => item.kind === 'unallocated')?.valueUsd).toBe('100');
    expect(unitemizedRemainder(value, account.id)?.valueUsd).toBe('100');
  });

  it('keeps the dust of a reconciled wallet total in crypto and flags only a breakdown that misses it', () => {
    const debank: Position = { ...position, instrumentId: null, name: 'USDC', assetType: 'crypto', quantity: null, valuationMode: 'manual_total', manualUnitPrice: null, observationId: 'o', source: 'debank', priceObservedAt: null };
    const data = state([{ ...debank, manualTotalValue: '100000' }, { ...debank, id: 'pool', kind: 'defi', protocol: 'Pool', manualTotalValue: '7202.51' }]);
    data.accounts = [{ ...account, kind: 'evm', source: 'debank', valuationMode: 'account_total', totalValueUsd: '107203', observationId: 'o' }];
    data.observations = [{ id: 'o', ownerId: 'u', accountId: 'a', positionId: null, source: 'debank', observedAt: now, fetchedAt: now, sourceAge: 'just now', parserVersion: 'test', totalValueUsd: '107203', detailComplete: false, precision: 'rounded', roundingErrorUsd: '0.5' }];
    let value = evaluatePortfolio(data, now);
    expect(value.valueUsd).toBe('107203');
    expect(value.items.find(item => item.kind === 'unallocated')).toMatchObject({ name: 'Other tokens', category: 'crypto', assetType: 'crypto', valueUsd: '0.49', includedInTotal: false });
    expect(groupValuation(value, 'category')).toEqual([expect.objectContaining({ key: 'crypto', valueUsd: '107203', sharePercent: '100' })]);
    expect(unitemizedRemainder(value, 'a')).toBeNull();
    // Rows a little above a whole-dollar total are rounding too and net out inside crypto.
    data.positions[1].manualTotalValue = '7203.3';
    value = evaluatePortfolio(data, now);
    expect(value.items.find(item => item.kind === 'unallocated')).toMatchObject({ name: 'Other tokens', valueUsd: '-0.3' });
    expect(unitemizedRemainder(value, 'a')).toBeNull();
    // A protocol the parser missed is larger than rounding: it stays visible as a gap.
    data.positions = data.positions.slice(0, 1);
    value = evaluatePortfolio(data, now);
    expect(value.valueUsd).toBe('107203');
    expect(unitemizedRemainder(value, 'a')).toMatchObject({ name: 'Not itemized', category: 'crypto', valueUsd: '7203' });
    data.accounts[0].totalValueUsd = null;
    value = evaluatePortfolio(data, now);
    expect(value.items.find(item => item.kind === 'unallocated')).toMatchObject({ name: 'Not itemized', category: 'crypto', valueUsd: null });
    expect(unitemizedRemainder(value, 'a')).toBeNull();
  });

  it('tolerates display rounding, dust and half a percent of a source total', () => {
    expect(reconciliationTolerance('100')).toBe('1');
    expect(reconciliationTolerance('-40000', '0.5')).toBe('200');
    expect(reconciliationTolerance('100', '3.5')).toBe('3.5');
  });

  it('uses the asset default unless the manual position sets a different reminder', () => {
    const entered = '2026-09-01T00:00:00Z';
    const manual: Position = { ...position, instrumentId: null, quantity: null, valuationMode: 'manual_total', manualUnitPrice: null, manualTotalValue: '100', observedAt: entered, priceObservedAt: entered };
    const data = state([
      manual,
      { ...manual, id: 'private', assetType: 'private' },
      { ...manual, id: 'property', assetType: 'other' },
      { ...manual, id: 'monthly', assetType: 'other', priceReminder: 'monthly' },
      { ...manual, id: 'fixed', assetType: 'other', priceReminder: 'never', currency: 'EUR' },
    ]);
    data.quotes = [fx('EUR', '1.1')];
    const stalePositions = (at: string) => evaluatePortfolio(data, at).items.filter(item => item.stale).map(item => item.positionId);
    expect(stalePositions(now)).toEqual(['p', 'monthly']);
    expect(stalePositions('2026-12-01T00:00:00Z')).toEqual(['p', 'private', 'property', 'monthly', 'fixed']);
    expect(evaluatePortfolio(data, '2026-12-01T00:00:00Z').items.find(item => item.positionId === 'fixed')).toMatchObject({ valueUsd: '110', staleFxOnly: true });
  });

  it('tells a value stale only from its exchange rate apart from one with an outdated price', () => {
    const later = '2026-12-01T00:00:00Z';
    const data = state([{ ...position, valuationMode: 'market', manualUnitPrice: null, currency: 'EUR' }]);
    data.instruments = [{ ...instrument, currency: 'EUR' }];
    const price: Quote = { ...fx('EUR', '50'), id: 'q', instrumentId: 'i', kind: 'close', observedAt: later, fetchedAt: later };
    data.quotes = [fx('EUR', '1.1'), price];
    expect(evaluatePortfolio(data, later).items[0]).toMatchObject({ valueUsd: '550', stale: true, staleFxOnly: true });
    data.quotes = [fx('EUR', '1.1'), { ...price, observedAt: now }];
    expect(evaluatePortfolio(data, later).items[0]).toMatchObject({ stale: true });
    expect(evaluatePortfolio(data, later).items[0].staleFxOnly).toBeUndefined();
  });

  it('marks carried automatic values stale while allowing a weekend last close', () => {
    const data = state([{ ...position, valuationMode: 'market', manualUnitPrice: null }]);
    data.quotes = [{ ...fx('USD', '70'), kind: 'realtime', instrumentId: 'i', observedAt: '2026-10-01T20:00:00Z' }];
    expect(evaluatePortfolio(data, now).quality).toBe('mixed');
    data.quotes[0].kind = 'close';
    data.quotes[0].observedAt = '2026-10-02T20:00:00Z';
    expect(evaluatePortfolio(data, '2026-10-04T20:00:00Z').quality).toBe('complete');
    data.accounts = [{ ...account, kind: 'evm', source: 'debank', valuationMode: 'account_total', totalValueUsd: '100', totalObservedAt: '2026-10-01T20:00:00Z' }];
    expect(evaluatePortfolio(data, now).quality).toBe('mixed');
  });

  it('keeps a delayed price current while the market is closed, as long as it is checked daily', () => {
    const data = state([{ ...position, valuationMode: 'market', manualUnitPrice: null }]);
    const friday = '2026-11-13T21:00:00Z';
    const monday = '2026-11-16T09:29:00Z';
    const held = (at: string) => evaluatePortfolio(data, at).items.find(item => item.positionId === 'p')!;
    data.quotes = [{ ...fx('USD', '70'), kind: 'delayed', instrumentId: 'i', observedAt: friday, fetchedAt: '2026-11-16T09:00:00Z' }];
    expect(held(monday)).toMatchObject({ priceObservedAt: friday, stale: false });
    data.quotes[0].stale = true;
    expect(held(monday).stale).toBe(true);
    data.quotes[0] = { ...data.quotes[0], stale: false, fetchedAt: '2026-11-15T09:00:00Z' };
    expect(held(monday).stale).toBe(true);
    data.quotes[0] = { ...data.quotes[0], observedAt: '2026-11-09T09:00:00Z', fetchedAt: monday };
    expect(held(monday).stale).toBe(true);
  });

  it('keeps capture time separate from approximate DeBank source age', () => {
    const data = state([]);
    data.accounts = [{ ...account, kind: 'evm', source: 'debank', valuationMode: 'account_total', totalValueUsd: '100', totalObservedAt: null, observationId: 'o' }];
    data.observations = [{ id: 'o', ownerId: 'u', accountId: 'a', positionId: null, source: 'debank', observedAt: now, fetchedAt: now, sourceAge: '1 hr ago', parserVersion: '1', totalValueUsd: '100', detailComplete: false }];
    let result = evaluatePortfolio(data, now);
    expect(result.quality).toBe('complete');
    expect(result.items[0]).toMatchObject({ observedAt: now, priceObservedAt: null });
    result = evaluatePortfolio(data, '2026-10-10T00:10:00Z');
    expect(result.quality).toBe('mixed');
    data.observations[0].sourceAge = null;
    expect(evaluatePortfolio(data, now).quality).toBe('mixed');
  });

  it('preserves conservative rounding uncertainty in portfolio and compact summaries', () => {
    const data = state([]);
    data.accounts = [{ ...account, kind: 'evm', source: 'debank', valuationMode: 'account_total', totalValueUsd: '37120', totalObservedAt: now, observationId: 'o' }];
    data.observations = [{ id: 'o', ownerId: 'u', accountId: 'a', positionId: null, source: 'debank', observedAt: now, fetchedAt: now, sourceAge: 'just now', parserVersion: '1', totalValueUsd: '37120', detailComplete: false, precision: 'rounded', roundingErrorUsd: '0.5' }];
    const value = evaluatePortfolio(data, now);
    expect(value).toMatchObject({ precision: 'rounded', roundingErrorUsd: '0.5' });
    const compact = createSnapshot(data, { id: 's', ownerId: 'u', timestamp: now, reason: 'refresh', idempotencyKey: 'one', detailed: false });
    expect(compact).toMatchObject({ precision: 'rounded', roundingErrorUsd: '0.5', items: [] });
    expect(compact.summaries?.accounts[0]).toMatchObject({ precision: 'rounded', roundingErrorUsd: '0.5' });
    data.observations[0].roundingErrorUsd = null;
    expect(evaluatePortfolio(data, now)).toMatchObject({ precision: 'rounded', roundingErrorUsd: null });
  });
});

describe('observed history', () => {
  it('preserves historical names and quality, marks carry only without renewing observations', () => {
    const data = state();
    const first = createSnapshot(data, { id: 's1', ownerId: 'u', timestamp: now, reason: 'manual', idempotencyKey: 'one' });
    data.positions[0] = { ...position, name: 'Renamed' };
    const next = createSnapshot(data, { id: 's2', ownerId: 'u', timestamp: '2026-10-10T00:10:00Z', reason: 'daily', idempotencyKey: 'two', previous: first });
    expect(first.items[0].name).toBe('Stock');
    expect(next.items[0].observedAt).toBe(now);
    expect(next.carryOnly).toBe(true);
    expect(compareSnapshots(first, next).changePercent).toBe('0');
  });

  it('does not publish percent for changed composition, partial coverage or nonpositive start', () => {
    const data = state();
    const first = createSnapshot(data, { id: 's1', ownerId: 'u', timestamp: now, reason: 'manual', idempotencyKey: 'one' });
    data.positions.push({ ...position, id: 'new' });
    const next = createSnapshot(data, { id: 's2', ownerId: 'u', timestamp: now, reason: 'manual', idempotencyKey: 'two' });
    expect(compareSnapshots(first, next)).toMatchObject({ changeUsd: '500', changePercent: null, compositionChanged: true });
    expect(compareSnapshots({ ...first, quality: 'partial' }, first).changePercent).toBeNull();
    expect(compareSnapshots({ ...first, valueUsd: '0' }, first).changePercent).toBeNull();
  });

  it('detects identity changes within the same position and excludes archived accounts', () => {
    const data = state();
    const before = evaluatePortfolio(data, now);
    data.instruments[0].exchange = 'XNYS';
    expect(evaluatePortfolio(data, now).compositionKey).not.toBe(before.compositionKey);
    data.accounts[0].archived = true;
    expect(evaluatePortfolio(data, now)).toMatchObject({ valueUsd: '0', totalCount: 0, items: [] });
  });

  it('recognizes new confirmation of an older component even when the latest component date is unchanged', () => {
    const data = state([{ ...position }, { ...position, id: 'old', observedAt: '2020-01-01T00:00:00Z', priceObservedAt: '2020-01-01T00:00:00Z' }]);
    const before = createSnapshot(data, { id: 's1', ownerId: 'u', timestamp: now, reason: 'daily', idempotencyKey: 'one' });
    data.positions[1].observedAt = '2026-10-08T00:00:00Z';
    expect(createSnapshot(data, { id: 's2', ownerId: 'u', timestamp: now, reason: 'daily', idempotencyKey: 'two', previous: before }).carryOnly).toBe(false);
  });

  it('keeps compact account/category summaries and identifies carried values without position details', () => {
    const data = state();
    const first = createSnapshot(data, { id: 's1', ownerId: 'u', timestamp: now, reason: 'manual', idempotencyKey: 'one', detailed: false });
    expect(first.items).toEqual([]);
    expect(first.summaries?.accounts).toEqual([expect.objectContaining({ key: 'a', valueUsd: '500' })]);
    expect(first.summaries?.categories).toEqual([expect.objectContaining({ key: 'equity', valueUsd: '500' })]);
    expect(first.observationFingerprint).toMatch(/^0x[0-9a-f]{64}$/);
    const next = createSnapshot(data, { id: 's2', ownerId: 'u', timestamp: '2026-10-10T00:10:00Z', reason: 'daily', idempotencyKey: 'two', previous: first });
    expect(next.carryOnly).toBe(true);
    expect(next.items).toHaveLength(1);
  });

  it('does not treat a refreshed USD identity FX row as a new manual cash observation', () => {
    const data = state([{ ...position, instrumentId: null, assetType: 'cash', valuationMode: 'fx', manualUnitPrice: null }]);
    data.quotes = [fx('USD', '1')];
    const first = createSnapshot(data, { id: 's1', ownerId: 'u', timestamp: now, reason: 'daily', idempotencyKey: 'one', detailed: false });
    data.quotes[0].observedAt = '2026-10-10T00:10:00Z';
    const next = createSnapshot(data, { id: 's2', ownerId: 'u', timestamp: '2026-10-10T00:10:00Z', reason: 'daily', idempotencyKey: 'two', previous: first });
    expect(next.carryOnly).toBe(true);
    expect(next.items[0].observedAt).toBe(now);
  });
});

describe('asset classes', () => {
  const token = (id: string, symbol: string, quantity: string, value: string, extra: Partial<Position> = {}): Position => ({ ...position, id, instrumentId: null, name: symbol, assetType: 'crypto', quantity,
    valuationMode: 'manual_total', manualUnitPrice: null, manualTotalValue: value, source: 'debank', chainId: '1',
    privateInstrument: { ...instrument, id: `token-${id}`, assetType: 'crypto', name: symbol, symbol, provider: 'DeBank', providerId: id, exchange: null, chainId: '1', contractAddress: `0x${id.padStart(40, '0')}` }, ...extra });
  const classes = (data: PortfolioData) => Object.fromEntries(evaluatePortfolio(data, now).items.map(item => [item.name, item.assetClass]));
  const allocation = (valuation: ReturnType<typeof evaluatePortfolio>) => groupValuation(valuation, 'assetClass').map(group => [group.key, group.valueUsd]);

  it('counts stablecoins near their peg as cash and everything else by type', () => {
    const data = state([
      position,
      { ...position, id: 'fund', name: 'Fund', assetType: 'fund', instrumentId: 'f' },
      { ...position, id: 'cash', name: 'EUR cash', assetType: 'cash', instrumentId: null, quantity: '100', valuationMode: 'fx', manualUnitPrice: null, currency: 'EUR' },
      token('1', 'USDC', '100', '100.10'), token('2', 'USD₮0', '50', '49.95'), token('3', 'usdc.e', '10', '10'),
      token('4', 'ETH', '1', '2000'), token('5', 'EURC', '100', '116')
    ]);
    data.instruments.push({ ...instrument, id: 'f', assetType: 'fund', symbol: 'FND', providerId: 'FND' });
    data.quotes.push(fx('EUR', '1.15'));
    expect(classes(data)).toEqual({ Stock: 'equity', Fund: 'equity', 'EUR cash': 'cash', USDC: 'cash', 'USD₮0': 'cash', 'usdc.e': 'cash', ETH: 'crypto', EURC: 'cash' });
  });

  it('keeps depegged, spoofed, unpriced and unknown-peg stablecoins in crypto', () => {
    const data = state([token('1', 'USDC', '100', '90'), token('2', 'USDT', '1000', '0.01'), token('3', 'DAI', '0', '0'), token('4', 'EURC', '100', '116')]);
    expect(classes(data)).toEqual({ USDC: 'crypto', USDT: 'crypto', DAI: 'crypto', EURC: 'crypto' });
  });

  it('groups allocation by class and derives the class of older snapshot items', () => {
    const deposit: Position = { ...position, id: 'deposit', name: 'Deposit', assetType: 'cash', kind: 'bank_deposit', instrumentId: null, quantity: '200', valuationMode: 'fx', manualUnitPrice: null };
    const valuation = evaluatePortfolio(state([position, token('1', 'USDC', '300', '300'), deposit]), now);
    expect(allocation(valuation)).toEqual([['equity', '500'], ['cash', '500']]);
    expect(allocation({ ...valuation, items: valuation.items.map(item => ({ ...item, assetClass: undefined })) }))
      .toEqual([['equity', '500'], ['crypto', '300'], ['cash', '200']]);
  });

  it('classifies an EVM wallet total and its unitemized remainder as crypto', () => {
    const data = state([token('1', 'USDC', '300', '300', { accountId: 'w', observationId: 'o' })]);
    data.accounts = [{ ...account, id: 'w', kind: 'evm', valuationMode: 'account_total', source: 'debank', totalValueUsd: '500', totalObservedAt: now, observationId: 'o' }];
    expect(allocation(evaluatePortfolio(data, now))).toEqual([['cash', '300'], ['crypto', '200']]);
  });
});

describe('DeBank wallets valued by their positions', () => {
  const observedAt = '2026-10-09T00:05:00.000Z';
  const wallet: Account = { ...account, id: 'w', name: 'Wallet', kind: 'evm', address: `0x${'1'.repeat(40)}`, source: 'debank', valuationMode: 'detailed', totalValueUsd: '1000', observationId: 'o' };
  const eth: Instrument = { ...instrument, id: 'defillama:1:native', assetType: 'crypto', name: 'ETH', symbol: 'ETH', provider: 'defillama', providerId: 'coingecko:ethereum', exchange: null, chainId: '1', native: true };
  const holding: Position = { ...position, id: 'eth', accountId: 'w', instrumentId: eth.id, name: 'ETH', assetType: 'crypto', quantity: '0.5', valuationMode: 'market', manualUnitPrice: null, sourceValueUsd: '900', source: 'debank', observationId: 'o', observedAt, priceObservedAt: null, chainId: '1' };
  const quote: Quote = { id: eth.id, instrumentId: eth.id, currency: 'USD', price: '2000', kind: 'delayed', source: 'DefiLlama', observedAt, fetchedAt: observedAt, dataDate: null, stale: false };
  const data = (overrides: Partial<PortfolioData> = {}): PortfolioData => structuredClone({ accounts: [wallet], positions: [holding], instruments: [eth], quotes: [quote],
    observations: [{ id: 'o', ownerId: 'u', accountId: 'w', positionId: null, source: 'debank', observedAt, fetchedAt: observedAt, sourceAge: 'just now', parserVersion: 'test', totalValueUsd: '1000', detailComplete: false, precision: 'rounded', roundingErrorUsd: '0.5' }],
    snapshots: [], settings: { timezone: 'UTC', observationStartedAt: now }, ...overrides });

  it('adds the market value of each holding and DeBank’s unexplained rest to the wallet', () => {
    const valuation = evaluatePortfolio(data(), now);
    expect(valuation.valueUsd).toBe('1100');
    expect(valuation.items.find(item => item.positionId === 'eth')).toMatchObject({ valueUsd: '1000', source: 'market', unitPrice: '2000', includedInTotal: true, availability: 'available', stale: false });
    expect(valuation.items.find(item => item.positionId === 'eth')?.precision).toBeUndefined();
    expect(valuation.items.find(item => item.kind === 'unallocated')).toMatchObject({ name: 'Not itemized', valueUsd: '100', includedInTotal: true, availability: 'unknown', precision: 'rounded' });
    expect(unitemizedRemainder(valuation, 'w')?.valueUsd).toBe('100');
  });

  it('keeps small dust as Other tokens and drops a negative rounding remainder', () => {
    const dust = evaluatePortfolio(data({ accounts: [{ ...wallet, totalValueUsd: '903' }] }), now);
    expect(dust.items.find(item => item.kind === 'unallocated')).toMatchObject({ name: 'Other tokens', valueUsd: '3', availability: 'available' });
    expect(unitemizedRemainder(dust, 'w')).toBeNull();
    const rounding = evaluatePortfolio(data({ accounts: [{ ...wallet, totalValueUsd: '899' }] }), now);
    expect(rounding.items.some(item => item.kind === 'unallocated')).toBe(false);
    expect(rounding.valueUsd).toBe('1000');
  });

  it('falls back to DeBank’s value without a quote and counts an unsynced wallet as unvalued', () => {
    const fallback = evaluatePortfolio(data({ quotes: [] }), now);
    expect(fallback.items.find(item => item.positionId === 'eth')).toMatchObject({ valueUsd: '900', source: 'debank', priceKind: 'delayed', precision: 'rounded' });
    const unsynced = evaluatePortfolio(data({ accounts: [{ ...wallet, totalValueUsd: null, observationId: null }], positions: [] }), now);
    expect(unsynced).toMatchObject({ quality: 'partial', valueUsd: '0' });
    expect(unsynced.items.find(item => item.kind === 'unallocated')).toMatchObject({ valueUsd: null, name: 'Not itemized' });
  });

  it('marks a holding stale when either its DeBank amount or its market price is old', () => {
    const later = '2026-10-10T00:10:00.000Z';
    const freshQuote = { ...quote, observedAt: later, fetchedAt: later };
    expect(evaluatePortfolio(data({ quotes: [freshQuote] }), later).items.find(item => item.positionId === 'eth')?.stale).toBe(true);
    expect(evaluatePortfolio(data({ quotes: [{ ...quote, stale: true }] }), now).items.find(item => item.positionId === 'eth')?.stale).toBe(true);
    expect(evaluatePortfolio(data(), now).items.find(item => item.positionId === 'eth')?.stale).toBe(false);
  });

  it('counts a DeBank lock label as locked', () => {
    const valuation = evaluatePortfolio(data({ positions: [{ ...holding, kind: 'defi', protocol: 'Dolomite', pool: 'Locked', locked: true }] }), now);
    expect(groupValuation(valuation, 'availability')).toEqual(expect.arrayContaining([expect.objectContaining({ key: 'locked', valueUsd: '1000' })]));
  });
});

describe('portfolio layer history', () => {
  const at = (data: PortfolioData, day: number, detailed = false) => createSnapshot(data, {
    id: String(day), idempotencyKey: String(day), ownerId: 'u', reason: 'daily', timestamp: new Date(Date.parse(now) + day * 86400000).toISOString(), detailed
  });
  const cryptoState = () => {
    const data = state([{ ...position, assetType: 'crypto', quantity: '1', manualUnitPrice: '100' }]);
    data.instruments = [{ ...instrument, assetType: 'crypto', provider: 'coingecko', providerId: 'bitcoin' }];
    return data;
  };
  it('reconciles adjacent price and quantity effects through a transfer and a later price move', () => {
    const data = cryptoState();
    const first = at(data, 0);
    data.positions[0] = { ...data.positions[0], quantity: '2', manualUnitPrice: '110' };
    const second = at(data, 1);
    const group = (points: Snapshot[]) => attributeHistory(points).groups.find(row => row.layer === 'crypto')!;
    expect(group([first, second])).toMatchObject({ price: '10', quantity: '110', change: '120', residual: '0' });
    data.accounts.push({ ...account, id: 'second' });
    data.positions = [{ ...data.positions[0], accountId: 'second', id: 'new-holding' }];
    const third = at(data, 2);
    expect(group([second, third])).toMatchObject({ change: '0', quantity: '0', residual: '0', instruments: [{ change: '0' }] });
    data.positions[0].manualUnitPrice = '100';
    expect(group([first, second, third, at(data, 3)])).toMatchObject({ price: '-10', quantity: '110', change: '100' });
    data.positions = [];
    expect(group([third, at(data, 3)])).toMatchObject({ quantity: '-220', residual: '0' });
  });
  it('tracks depegs by identity, values debt with its sign and keeps legacy ambiguity visible', () => {
    const data = cryptoState();
    data.instruments[0].providerId = 'usd-coin';
    data.positions[0] = { ...data.positions[0], quantity: '10', direction: 'liability', manualUnitPrice: '1' };
    const first = at(data, 0);
    data.positions[0].manualUnitPrice = '0.8';
    const second = at(data, 1, true);
    expect(second.layers).toMatchObject({ stable: '-8', crypto: '0' });
    expect(attributeHistory([first, second]).groups.find(row => row.layer === 'stable')).toMatchObject({ price: '2', quantity: '0' });
    delete first.layers; delete first.layerHoldings;
    delete second.layers; delete second.layerHoldings;
    expect(snapshotLayers(first)).toMatchObject({ crypto: null, stable: null, cash: '0' });
    expect(attributeHistory([first, second]).recovered[second.id].stable).toBe('-8');
    expect(attributeHistory([first, second]).groups.find(row => row.layer === 'stable')?.available).toBe(false);
  });
  it('keeps alternating legacy observations on one comparable stack and preserves the valued portion of partial snapshots', () => {
    const data = cryptoState();
    data.instruments.push({ ...data.instruments[0], id: 'usdc', providerId: 'usd-coin' });
    data.positions.push({ ...data.positions[0], id: 'stable', instrumentId: 'usdc', manualUnitPrice: '1', quantity: '40' });
    const compact = at(data, 0);
    const detailed = at(data, 1, true);
    for (const point of [compact, detailed]) {
      delete point.layers;
      delete point.layerHoldings;
    }
    const report = attributeHistory([compact, detailed]);
    for (const point of [compact, detailed]) {
      expect(chartLayerValues(point, layers, report.recovered[point.id])).toMatchObject({
        combined: true, values: { crypto: '140', stable: '0' }, subtotal: '140'
      });
    }
    expect(chartLayerValues(compact, ['stable'])).toMatchObject({ subtotal: null, splitUnavailable: true });
    expect(chartLayerValues(compact, ['crypto'])).toMatchObject({ subtotal: null, splitUnavailable: true });
    expect(chartLayerValues(compact, ['cash'])).toMatchObject({ subtotal: '0', splitUnavailable: false });
    expect(chartLayerValues(detailed, ['stable'], report.recovered[detailed.id]).subtotal).toBe('40');

    data.positions.push({ ...data.positions[0], id: 'unpriced', manualUnitPrice: null });
    const partial = at(data, 2);
    const valued = attributeHistory([partial]).valued[partial.id];
    expect(partial.layers?.crypto).toBeNull();
    expect(chartLayerValues(partial, layers, valued)).toMatchObject({
      combined: false, values: { crypto: '100', stable: '40' }, subtotal: '140'
    });
  });
  it('reports missing prices only within the selection and preserves the scale for net debt', () => {
    const values = { crypto: '-100', equity: '200', cash: '0', stable: '0', other: '0' };
    const coverage = { ...values, crypto: null };
    for (let mask = 0; mask < 32; mask++) {
      const selected = layers.filter((_, index) => mask & (1 << index));
      const amount = (selected.includes('equity') ? 200 : 0) - (selected.includes('crypto') ? 100 : 0);
      expect(layerSelection(values, selected, coverage)).toEqual({
        amount: String(amount), incomplete: selected.includes('crypto')
      });
    }
    expect(layerExtent([{ timestamp: now, values, combined: false }])).toEqual({ low: -100, high: 200 });
  });
  it('orders calm layers first and keeps priced bands when a selected legacy layer has no split', () => {
    const sample = (hour: number, crypto: string | null, cash: string, equity: string) => ({
      timestamp: new Date(Date.parse(now) + hour * 3_600_000).toISOString(), combined: false,
      values: { cash, crypto, equity, other: '0', stable: '40' }
    });
    expect(chartLayerOrder([sample(0, '100', '500', '80'), sample(1, '140', '500', '85')]))
      .toEqual(['cash', 'stable', 'other', 'equity', 'crypto']);
    const stack = chartLayerStack([
      sample(0, null, '500', '80'), sample(1, '100', '500', '85'), sample(2, null, '500', '86'),
      sample(3, '120', '500', '87'), sample(4, '140', '500', '90')
    ], ['cash', 'equity', 'crypto']);
    expect(stack.rows.map(row => row.values)).toEqual([
      [500, 80, null], [500, 85, null], [500, 86, null], [null, null, null], [500, 87, 120], [500, 90, 140]
    ]);
    expect(stack.markers).toEqual([[], [], [[sample(1, '100', '500', '85').timestamp, 685]]]);
    const stableOnly = chartLayerStack([0, 1, 2].map(hour => {
      const row = sample(hour, null, '500', '80');
      return { ...row, values: { ...row.values, stable: hour === 1 ? '-40' : null } };
    }), ['cash', 'equity', 'stable']);
    expect(stableOnly.markers).toEqual([[], [], [[sample(1, null, '500', '80').timestamp, -40]]]);
    const combined = chartLayerStack([0, 1].map(hour => ({
      ...sample(hour, '140', '500', '80'), combined: true
    })), ['cash', 'stable', 'crypto']);
    expect(combined.order).toEqual(['cash', 'stable', 'combinedCrypto', 'crypto']);
    expect(combined.rows.map(row => row.values)).toEqual([[500, null, 140, null], [500, null, 140, null]]);
    expect(chartLayerStack([sample(0, '100', '500', '80')], []).markers).toEqual([]);
  });
  it('keeps Binance-Peg USDT in stablecoins when depegged and reclassifies snapshots with its saved identity', () => {
    const data = cryptoState();
    Object.assign(data.instruments[0], {
      chainId: '56', contractAddress: '0x55d398326f99059ff775485246999027b3197955'
    });
    data.positions[0].manualUnitPrice = '0.8';
    data.positions[0].quantity = '10';
    const snapshot = at(data, 0);
    expect(snapshot.layers).toMatchObject({ stable: '8', crypto: '0' });
    const legacy = { ...snapshot, layers: { ...snapshot.layers!, crypto: '8', stable: '0' },
      layerHoldings: snapshot.layerHoldings!.map(row => ({ ...row, layer: 'crypto' as const })) };
    const report = attributeHistory([legacy]);
    expect(chartLayerValues(legacy, ['stable'], report.recovered[snapshot.id]).subtotal).toBe('8');
    expect(legacy.layers.crypto).toBe('8');

    data.positions[0].kind = 'defi';
    data.positions[0].protocol = 'Lending';
    const lending = at(data, 1, true);
    expect(lending.items[0]).toMatchObject({ defi: true, instrumentKey: lending.layerHoldings?.[0].instrument });
    expect(lending.layers).toMatchObject({ stable: '8', crypto: '0' });
    expect(lending.layerHoldings?.[0].instrument).toBe('erc20:56:0x55d398326f99059ff775485246999027b3197955');
  });
  it('marks changed layer assignments without turning them into price or quantity moves', () => {
    const data = cryptoState();
    const before = at(data, 0);
    data.instruments[0].providerId = 'usd-coin';
    const after = at(data, 1);
    const report = attributeHistory([before, after]);
    expect(report.reclassifications[after.timestamp]).toEqual([{ from: 'crypto', to: 'stable', count: 1 }]);
    expect(report.groups.every(row => row.price === '0' && row.quantity === '0')).toBe(true);
    expect(report.groups.find(row => row.layer === 'stable')?.residual).toBe('100');
  });
  it('includes FX and separates manual revaluations and fees into the residual', () => {
    const data = state([{ ...position, currency: 'EUR', quantity: '2', manualUnitPrice: '10' },
      { ...position, id: 'private', assetType: 'private', valuationMode: 'manual_total', manualTotalValue: '100', instrumentId: null }]);
    data.quotes = [fx('EUR', '1')];
    const first = at(data, 0);
    data.quotes = [fx('EUR', '1.5')];
    data.positions[0].entryPrice = '10'; data.positions[0].feePercent = '10';
    data.positions[1].manualTotalValue = '120';
    const groups = attributeHistory([first, at(data, 1)]).groups;
    expect(groups.find(row => row.layer === 'equity')).toMatchObject({ change: '7', price: '10', residual: '-3' });
    expect(groups.find(row => row.layer === 'other')).toMatchObject({ change: '20', price: '0', residual: '20' });
  });
  it('reconciles itemized positions and the unallocated remainder of a total-valued account once', () => {
    const data = state([{ ...position, quantity: '1', manualUnitPrice: '80', observationId: 'current' }]);
    data.accounts[0] = { ...account, kind: 'evm', valuationMode: 'account_total', totalValueUsd: '100', observationId: 'current' };
    expect(at(data, 0).layers).toMatchObject({ equity: '80', crypto: '20' });
  });
});
