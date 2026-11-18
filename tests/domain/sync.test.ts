import { describe, expect, it } from 'vitest';
import { evaluatePortfolio } from '../../src/lib/domain/valuation';
import { switchBalanceSource } from '../../src/lib/domain/sync';
import { syncSourceFor, SYNC_SOURCES } from '../../src/lib/domain/sync-sources';
import { newInstrument, newPosition } from '../../src/lib/domain/records';
import type { Account, PortfolioData } from '../../src/lib/domain/types';

const now = '2026-11-18T12:00:00.000Z';
const wallet: Account = { id: 'w', ownerId: 'u', name: 'Main wallet', kind: 'evm', address: `0x${'1'.repeat(40)}`, valuationMode: 'detailed', source: 'debank', totalValueUsd: '1000', totalObservedAt: now, observationId: 'o', detailComplete: true, stale: false, archived: false, version: 3 };
const synced = { ownerId: 'u', accountId: 'w', observedAt: now, source: 'debank' as const, observationId: 'o', assetType: 'crypto' as const };

function portfolio(): PortfolioData {
  return {
    accounts: [structuredClone(wallet)],
    instruments: [newInstrument({ id: 'eth', assetType: 'crypto', name: 'Ether', symbol: 'ETH', provider: 'defillama', providerId: 'coingecko:ethereum' }), newInstrument({ id: 'new', assetType: 'crypto', name: 'New token', symbol: 'NEW', provider: 'defillama', providerId: 'ethereum:0xnew' })],
    quotes: [{ id: 'q', instrumentId: 'eth', currency: 'USD', price: '300', kind: 'delayed', source: 'DefiLlama', observedAt: now, fetchedAt: now, dataDate: null, stale: false }],
    positions: [
      // A token with a market price, one DefiLlama has not priced yet, and a DeFi row DeBank values itself; each keeps DeBank's own value too.
      newPosition({ ...synced, id: 'token', name: 'Ether', instrumentId: 'eth', quantity: '2', valuationMode: 'market', sourceValueUsd: '600' }),
      newPosition({ ...synced, id: 'unpriced', name: 'New token', instrumentId: 'new', quantity: '5', valuationMode: 'market', sourceValueUsd: '50' }),
      newPosition({ ...synced, id: 'pool', name: 'Aave supply', kind: 'defi', protocol: 'Aave', valuationMode: 'manual_total', manualTotalValue: '250' }),
      newPosition({ ownerId: 'u', accountId: 'w', id: 'old', name: 'Gone token', observedAt: now, source: 'debank', closed: true })
    ],
    observations: [{ id: 'o', ownerId: 'u', accountId: 'w', positionId: null, source: 'debank', observedAt: now, fetchedAt: now, sourceAge: 'just now', parserVersion: 'test', totalValueUsd: '1000', detailComplete: true }],
    snapshots: [], settings: { timezone: 'UTC', observationStartedAt: now }
  };
}

describe('balance sources', () => {
  it('gives every syncable account type exactly one sync', () => {
    expect(syncSourceFor('evm')).toBe('debank');
    expect(syncSourceFor('bitcoin')).toBe('bitcoin');
    expect(syncSourceFor('exchange')).toBe('binance');
    expect(syncSourceFor('bank')).toBeNull();
    expect(new Set(Object.values(SYNC_SOURCES).map(source => source.kind)).size).toBe(Object.keys(SYNC_SOURCES).length);
  });

  it('hands a synced wallet over to be kept by hand without changing its value, remainder included', () => {
    const state = portfolio();
    expect(evaluatePortfolio(state, now).valueUsd).toBe('1000');
    const next: Account = { ...state.accounts[0], source: 'manual' };
    switchBalanceSource(state, state.accounts[0], next, now);
    state.accounts = [next];
    expect(evaluatePortfolio(state, now).valueUsd).toBe('1000');
    const open = state.positions.filter(position => !position.closed);
    expect(open.every(position => position.source === 'manual' && position.observationId === null)).toBe(true);
    // The priced token keeps its market price; a value the sync supplied becomes a hand-entered total.
    expect(open.find(position => position.id === 'token')).toMatchObject({ valuationMode: 'market', quantity: '2' });
    expect(open.find(position => position.id === 'unpriced')).toMatchObject({ valuationMode: 'manual_total', manualTotalValue: '50' });
    expect(open.find(position => position.id === 'unpriced')).not.toHaveProperty('sourceValueUsd');
    // What DeBank counted beyond its rows becomes a position of its own.
    expect(open.find(position => position.name === 'Not itemized')).toMatchObject({ kind: 'defi', valuationMode: 'manual_total', manualTotalValue: '100' });
    // A closed row stays as it was, and the sync's own total and observation leave with the sync.
    expect(state.positions.find(position => position.id === 'old')).toMatchObject({ source: 'debank', closed: true });
    expect(next).toMatchObject({ totalValueUsd: null, totalObservedAt: null, observationId: null });
  });

  it('keeps the value of a wallet DeBank valued by its total, down to the rounding dust', () => {
    const state = portfolio();
    Object.assign(state.accounts[0], { valuationMode: 'account_total', totalValueUsd: '900.4' });
    state.observations[0] = { ...state.observations[0], totalValueUsd: '900.4', precision: 'rounded', roundingErrorUsd: '0.5' };
    expect(evaluatePortfolio(state, now).valueUsd).toBe('900.4');
    const next: Account = { ...state.accounts[0], source: 'manual', valuationMode: 'detailed' };
    switchBalanceSource(state, state.accounts[0], next, now);
    state.accounts = [next];
    expect(evaluatePortfolio(state, now).valueUsd).toBe('900.4');
    expect(state.positions.find(position => position.name === 'Other tokens')).toMatchObject({ manualTotalValue: '0.4', source: 'manual' });
  });

  it('closes the positions kept by hand when a sync takes the account over', () => {
    const state = portfolio();
    const manual: Account = { ...state.accounts[0], source: 'manual', totalValueUsd: null, observationId: null };
    state.accounts = [manual];
    state.positions = [newPosition({ ownerId: 'u', accountId: 'w', id: 'cash', name: 'USDC', observedAt: now, assetType: 'crypto', kind: 'defi', valuationMode: 'manual_total', manualTotalValue: '40' })];
    const next: Account = { ...manual, source: 'debank' };
    switchBalanceSource(state, manual, next, now);
    expect(state.positions[0]).toMatchObject({ closed: true, manualTotalValue: '0', source: 'manual', version: 2 });
  });
});
