import { describe, expect, it } from 'vitest';
import { evaluatePortfolio, evaluatePosition, isPositionLocked } from '../../src/lib/domain/valuation';
import { validatePosition } from '../../src/lib/domain/validation';
import { exportPortfolioJson, parsePositionCsv, positionsToCsv, validateImport } from '../../src/lib/domain/transfer';
import type { Instrument, PortfolioData, Position, Quote } from '../../src/lib/domain/types';

const now = '2026-10-25T00:00:00.000Z';
const instrument: Instrument = { id: 'yahoo:ABC', assetType: 'equity', name: 'Example', symbol: 'ABC', currency: 'USD', quoteUnitFactor: '1', provider: 'yahoo', providerId: 'ABC', exchange: 'NMS', isin: null, chainId: null, contractAddress: null, native: false, iconUrl: null };
const position: Position = { id: 'p', ownerId: 'u', accountId: 'a', instrumentId: null, name: 'Example IPO', assetType: 'equity', kind: 'standard', direction: 'asset', quantity: '100', valuationMode: 'market', currency: 'USD', manualUnitPrice: null, manualTotalValue: null, chainId: null, protocol: null, pool: null, observedAt: now, priceObservedAt: now, observationId: null, source: 'manual', stale: false, note: '', unlockAt: null, withdrawalRestriction: '', closed: false, version: 1, entryPrice: '10', feePercent: '5', profitFeePercent: '20' };
const quote = (price: string): Quote => ({ id: 'q', instrumentId: instrument.id, currency: 'USD', price, kind: 'delayed', source: 'Yahoo Finance', observedAt: now, fetchedAt: now, dataDate: null, stale: false });
function state(positions = [position]): PortfolioData {
  return structuredClone({ accounts: [{ id: 'a', ownerId: 'u', name: 'Broker', kind: 'broker', address: null, valuationMode: 'detailed', source: 'manual', totalValueUsd: null, totalObservedAt: null, observationId: null, detailComplete: false, stale: false, archived: false, version: 1 }], positions, instruments: [instrument], quotes: [], observations: [], snapshots: [], settings: { timezone: 'UTC', observationStartedAt: now } });
}

describe('position entry price and exit commissions', () => {
  it('values an unlisted IPO at entry price less its exit fee without needing an instrument', () => {
    expect(validatePosition(position, [])).toEqual([]);
    expect(evaluatePosition(position, [], [], now)).toMatchObject({ valueUsd: '950', unitPrice: '10', priceKind: 'manual', stale: false, investment: { invested: '1000', grossValue: '1000', fee: '50', profitFee: '0', netValue: '950', profit: '-50' } });
  });

  it.each([['15', '1350', '100'], ['8', '750', '0'], ['10', '950', '0'], ['0', '-50', '0']])('deducts exit fees at a market price of %s', (price, net, profitFee) => {
    const listed = { ...position, instrumentId: instrument.id };
    expect(validatePosition(listed, [instrument])).toEqual([]);
    expect(evaluatePosition(listed, [instrument], [quote(price)], now)).toMatchObject({ valueUsd: net, unitPrice: price, source: 'market', investment: { fee: '50', profitFee, netValue: net } });
  });

  it.each([['16', '40', '112', '1448'], ['10.2', '40', '0', '980'], ['0.2', '20', '0', '0'], ['0', '0', '0', '0']])(
    'takes a fixed commission from proceeds before charging on profit at %s', (price, fee, profitFee, net) => {
      const fixed = { ...position, instrumentId: instrument.id, feePercent: undefined, feeAmount: '40' };
      expect(evaluatePosition(fixed, [instrument], [quote(price)], now)).toMatchObject({
        valueUsd: net, investment: { fee, profitFee, netValue: net }
      });
    }
  );

  it('preserves a fixed general commission through CSV and JSON and rejects conflicting terms', () => {
    const fixed = { ...position, instrumentId: instrument.id, feePercent: undefined, feeAmount: '40' };
    const data = state([fixed]);
    const csv = parsePositionCsv(positionsToCsv(data), data);
    const json = validateImport(JSON.parse(exportPortfolioJson(data, 'u', now)));
    expect(csv.issues).toEqual([]);
    for (const imported of [csv.positions[0], json.data?.positions[0]]) {
      expect(imported).toMatchObject({ feeAmount: '40', profitFeePercent: '20' });
      expect(imported?.feePercent).toBeUndefined();
    }
    for (const change of [{ feePercent: '4' }, { feeAmount: '-1' }, { entryPrice: undefined, profitFeePercent: undefined }]) {
      expect(validatePosition({ ...fixed, ...change }, [instrument])).not.toHaveLength(0);
    }
  });

  it.each([['15', '35'], ['8', '-25'], ['10', '-5'], ['0', '-105']])('reports net ROI at a market price of %s without changing entry price', (price, roiPercent) => {
    const listed = { ...position, instrumentId: instrument.id };
    expect(evaluatePosition(listed, [instrument], [quote(price)], now).investment?.roiPercent).toBe(roiPercent);
    expect(listed.entryPrice).toBe('10');
  });

  it('reports ROI from manual and entry-price valuations and leaves an undefined basis unvalued', () => {
    expect(evaluatePosition(position, [], [], now).investment?.roiPercent).toBe('-5');
    const noFees = { ...position, feePercent: undefined, profitFeePercent: undefined };
    expect(evaluatePosition(noFees, [], [], now).investment?.roiPercent).toBe('0');
    expect(evaluatePosition({ ...noFees, assetType: 'other', valuationMode: 'manual_price', manualUnitPrice: '15' }, [], [], now).investment?.roiPercent).toBe('50');
    expect(evaluatePosition({ ...position, quantity: '0' }, [], [], now).investment?.roiPercent).toBeNull();
    expect(evaluatePosition({ ...position, closed: true }, [], [], now).investment?.roiPercent).toBeNull();
    expect(evaluatePosition({ ...noFees, entryPrice: undefined, instrumentId: instrument.id }, [instrument], [quote('15')], now).investment).toBeUndefined();
  });

  it('keeps commissions separate for two deals sharing a quote and includes net values in allocation', () => {
    const data = state([{ ...position, instrumentId: instrument.id }, { ...position, id: 'p2', instrumentId: instrument.id, entryPrice: '12', feePercent: '0', profitFeePercent: '10' }]);
    data.quotes = [quote('15')];
    const value = evaluatePortfolio(data, now);
    expect(value.valueUsd).toBe('2820');
    expect(value.items.map(item => [item.category, item.valueUsd])).toEqual([['equity', '1350'], ['equity', '1470']]);
  });

  it('uses the entry currency for costs and profit with a foreign quote in minor currency units', () => {
    const listed = { ...position, instrumentId: instrument.id };
    const gbp = { ...instrument, currency: 'GBP', quoteUnitFactor: '0.01' };
    const quotes: Quote[] = [{ ...quote('1200'), currency: 'GBP' }, { ...quote('1.25'), id: 'fx', instrumentId: null, currency: 'GBP', kind: 'fx' }];
    expect(evaluatePosition(listed, [gbp], quotes, now)).toMatchObject({ valueUsd: '1350', investment: { invested: '1000', grossValue: '1500', fee: '50', profitFee: '100', roiPercent: '35' } });
    expect(evaluatePosition(listed, [gbp], quotes.slice(0, 1), now).valueUsd).toBeNull();
    expect(evaluatePosition({ ...listed, currency: 'EUR' }, [instrument], [quote('15')], now).valueUsd).toBeNull();
  });

  it('calculates ROI in the entry currency even when its USD exchange rate is unavailable', () => {
    const listed = { ...position, instrumentId: instrument.id, currency: 'GBP' };
    const gbp = { ...instrument, currency: 'GBP', quoteUnitFactor: '0.01' };
    expect(evaluatePosition(listed, [gbp], [{ ...quote('1200'), currency: 'GBP' }], now)).toMatchObject({ valueUsd: null, investment: { grossValue: '1200', netValue: '1110', roiPercent: '11' } });
  });

  it('keeps market value known without entry-currency FX when there are no exit fees', () => {
    const listed = { ...position, instrumentId: instrument.id, currency: 'EUR', feePercent: undefined, profitFeePercent: undefined };
    expect(evaluatePosition(listed, [instrument], [quote('15')], now)).toMatchObject({ valueUsd: '1500', investment: { invested: '1000', grossValue: null, profitFee: '0', netValue: null, roiPercent: null } });
    const staleFx: Quote = { ...quote('1.2'), id: 'fx', instrumentId: null, currency: 'EUR', kind: 'fx', stale: true };
    expect(evaluatePosition(listed, [instrument], [quote('15'), staleFx], now)).toMatchObject({ valueUsd: '1500', stale: false });
  });

  it('preserves manual total prices when entry price and quantity are recorded', () => {
    const manual: Position = { ...position, assetType: 'other', valuationMode: 'manual_total', manualTotalValue: '1500' };
    expect(validatePosition(manual, [])).toEqual([]);
    expect(evaluatePosition(manual, [], [], now)).toMatchObject({ valueUsd: '1350', unitPrice: null });
  });

  it('uses entry price only when no quote exists and retains stale market quotes', () => {
    const listed = { ...position, instrumentId: instrument.id };
    expect(evaluatePosition(listed, [instrument], [], now)).toMatchObject({ valueUsd: '950', priceKind: 'manual', stale: false });
    expect(evaluatePosition({ ...listed, observationId: 'account-total' }, [instrument], [], now)).toMatchObject({ valueUsd: '950', priceKind: 'manual' });
    expect(evaluatePosition(listed, [instrument], [], '2026-11-02T00:00:00Z')).toMatchObject({ valueUsd: '950', stale: true, priceKind: 'manual' });
    expect(evaluatePosition(listed, [instrument], [{ ...quote('15'), stale: true }], now)).toMatchObject({ valueUsd: '1350', stale: true, priceKind: 'delayed' });
  });

  it.each([{ stale: true, observedAt: now }, { stale: false, observedAt: '2026-09-01T00:00:00Z' }])('marks IPO net value stale when entry-currency FX is stale: %j', fxState => {
    const quotes: Quote[] = [quote('15'), { ...quote('1.2'), ...fxState, id: 'fx', instrumentId: null, currency: 'EUR', kind: 'fx' }];
    expect(evaluatePosition({ ...position, instrumentId: instrument.id, currency: 'EUR' }, [instrument], quotes, now)).toMatchObject({ valueUsd: '1380', stale: true });
  });

  it.each([{ quantity: '0' }, { closed: true }])('does not charge fees on an empty or closed position: %j', change => {
    expect(evaluatePosition({ ...position, ...change }, [], [], now)).toMatchObject({ valueUsd: '0', investment: { invested: '0', fee: '0', profitFee: '0', netValue: '0' } });
  });

  it('accepts optional terms on ordinary stocks and other quantity-based assets', () => {
    const listed = { ...position, instrumentId: instrument.id, entryPrice: undefined, feePercent: undefined, profitFeePercent: undefined };
    expect(validatePosition(listed, [instrument])).toEqual([]);
    expect(evaluatePosition(listed, [instrument], [quote('15')], now)).toMatchObject({ valueUsd: '1500', investment: undefined });
    const unlisted = { ...position, feePercent: undefined, profitFeePercent: undefined };
    expect(validatePosition(unlisted, [])).toEqual([]);
    expect(evaluatePosition(unlisted, [], [], now)).toMatchObject({ valueUsd: '1000', investment: { fee: '0', profitFee: '0' } });
    const manual: Position = { ...position, assetType: 'other', valuationMode: 'manual_price', manualUnitPrice: '15' };
    expect(validatePosition(manual, [])).toEqual([]);
    expect(evaluatePosition(manual, [], [], now)).toMatchObject({ valueUsd: '1350', unitPrice: '15' });
    expect(evaluatePosition({ ...manual, feePercent: undefined }, [], [], now).valueUsd).toBe('1400');
    expect(evaluatePosition({ ...manual, profitFeePercent: undefined }, [], [], now).valueUsd).toBe('1450');
  });

  it('round-trips general terms and locks through JSON and rejects malformed terms', () => {
    const data = state([{ ...position, locked: true }]);
    const exported = JSON.parse(exportPortfolioJson(data, 'u', now));
    expect(validateImport(exported).data?.positions[0]).toMatchObject({ entryPrice: '10', feePercent: '5', profitFeePercent: '20', locked: true });
    for (const change of [{ entryPrice: '0' }, { entryPrice: null }, { entryPrice: 'NaN' }, { feePercent: '101' }, { feePercent: '' }, { profitFeePercent: '-1' }]) {
      expect(validatePosition({ ...position, ...change } as Position, []).length).toBeGreaterThan(0);
      expect(validateImport({ ...exported, positions: [{ ...exported.positions[0], ...change }] }).data).toBeNull();
    }
  });

  it('requires a cost basis and quantity for fees and never guesses a missing market price', () => {
    for (const change of [{ entryPrice: undefined }, { direction: 'liability' }, { source: 'debank' }, { valuationMode: 'manual_total', quantity: null, manualTotalValue: '100' }]) {
      expect(validatePosition({ ...position, ...change } as Position, []).length).toBeGreaterThan(0);
    }
    const listed = { ...position, instrumentId: instrument.id, entryPrice: undefined, feePercent: undefined, profitFeePercent: undefined };
    expect(evaluatePosition(listed, [instrument], [], now).valueUsd).toBeNull();
    expect(validatePosition({ ...listed, instrumentId: null }, [])).toContainEqual(expect.objectContaining({ path: 'instrumentId' }));
  });

  it('round-trips listed and unlisted IPO terms, deal names and availability through CSV', () => {
    const data = state([{ ...position, locked: true }, { ...position, id: 'p2', name: 'Second deal', instrumentId: instrument.id, locked: true, unlockAt: '2099-01-01T00:00:00Z', withdrawalRestriction: 'Broker settlement', entryPrice: '12', feePercent: '2', profitFeePercent: '15' }]);
    const imported = parsePositionCsv(positionsToCsv(data), data);
    expect(imported.issues).toEqual([]);
    expect(imported.positions).toHaveLength(2);
    for (let index = 0; index < 2; index++) {
      const { name, entryPrice, feePercent, profitFeePercent, locked, unlockAt, withdrawalRestriction, instrumentId } = data.positions[index];
      expect(imported.positions[index]).toMatchObject({ name, entryPrice, feePercent, profitFeePercent, locked, unlockAt, withdrawalRestriction, instrumentId });
    }
    expect(evaluatePortfolio({ ...data, positions: imported.positions }, now).valueUsd).toBe(evaluatePortfolio(data, now).valueUsd);
  });
});

describe('position availability', () => {
  it('supports existing dates, unknown-date locks and the exact unlock boundary without affecting value', () => {
    expect(isPositionLocked(position, now)).toBe(false);
    expect(isPositionLocked({ ...position, locked: true }, now)).toBe(true);
    expect(isPositionLocked({ ...position, unlockAt: '2026-10-26T00:00:00Z' }, now)).toBe(true);
    expect(isPositionLocked({ ...position, locked: true, unlockAt: now }, now)).toBe(false);
    expect(isPositionLocked({ ...position, locked: true, unlockAt: '2026-10-24T00:00:00Z' }, now)).toBe(false);
    expect(isPositionLocked({ ...position, locked: true, closed: true }, now)).toBe(false);
    expect(evaluatePortfolio(state([{ ...position, locked: true }]), now).valueUsd).toBe('950');
  });
  it('validates optional lock metadata without rejecting older positions', () => {
    expect(validatePosition({ ...position, locked: true }, [])).toEqual([]);
    expect(validatePosition({ ...position, locked: 'false' } as unknown as Position, [])).toContainEqual(expect.objectContaining({ path: 'locked' }));
    expect(validatePosition({ ...position, locked: false, unlockAt: now }, [])).toContainEqual(expect.objectContaining({ path: 'unlockAt' }));
  });
});

describe('private investments', () => {
  it('records an unlisted allocation without a ticker or fabricated share count', () => {
    const privatePosition: Position = { ...position, assetType: 'private', quantity: null, valuationMode: 'manual_total', manualTotalValue: '35000', entryPrice: undefined, feePercent: undefined, profitFeePercent: undefined, locked: true };
    expect(validatePosition(privatePosition, [])).toEqual([]);
    expect(evaluatePortfolio(state([privatePosition]), now)).toMatchObject({ valueUsd: '35000', items: [expect.objectContaining({ category: 'private', valueUsd: '35000' })] });
    const data = state([privatePosition]);
    expect(validateImport(JSON.parse(exportPortfolioJson(data, 'u', now))).data?.positions[0]).toMatchObject({ assetType: 'private', quantity: null, manualTotalValue: '35000', locked: true });
    const csv = parsePositionCsv(positionsToCsv(data), data);
    expect(csv.issues).toEqual([]);
    expect(csv.positions[0]).toMatchObject({ assetType: 'private', quantity: null, manualTotalValue: '35000', locked: true });
  });

  it('retains investment terms on a manually valued private deal through transfers', () => {
    const privatePosition: Position = { ...position, assetType: 'private', valuationMode: 'manual_price', manualUnitPrice: '15', locked: true, unlockAt: '2027-09-11T00:00:00Z' };
    const data = state([privatePosition]);
    expect(validatePosition(privatePosition, [])).toEqual([]);
    expect(evaluatePosition(privatePosition, [], [], now)).toMatchObject({ valueUsd: '1350', investment: { invested: '1000', fee: '50', profitFee: '100' } });
    for (const restored of [validateImport(JSON.parse(exportPortfolioJson(data, 'u', now))).data?.positions[0], parsePositionCsv(positionsToCsv(data), data).positions[0]]) {
      expect(restored).toMatchObject({ assetType: 'private', entryPrice: '10', feePercent: '5', profitFeePercent: '20', quantity: '100', locked: true, unlockAt: '2027-09-11T00:00:00Z' });
    }
    expect(validatePosition({ ...privatePosition, valuationMode: 'market', manualUnitPrice: null }, [])).toContainEqual(expect.objectContaining({ path: 'valuationMode' }));
  });
});
