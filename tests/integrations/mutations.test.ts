import { describe, expect, it } from 'vitest';
import { applyMutation } from '../../src/lib/shared/operations.ts';
import type { Account, PortfolioData, Position } from '../../src/lib/domain/types.ts';

const owner = '11111111-1111-4111-8111-111111111111';
const account: Account = { id: '22222222-2222-4222-8222-222222222222', ownerId: owner, name: 'Bank', kind: 'bank', address: null, valuationMode: 'detailed', source: 'manual', totalValueUsd: null, totalObservedAt: null, observationId: null, detailComplete: true, stale: false, archived: false, version: 1 };
const now = '2026-10-09T12:00:00.000Z';
const state = (): PortfolioData => ({ accounts: [account], positions: [], instruments: [], quotes: [], observations: [], snapshots: [], settings: { timezone: 'UTC', observationStartedAt: null } });

describe('shared mutations', () => {
  it('persists clock preferences, preserves them on timezone-only saves and rejects invalid formats', () => {
    const saved = applyMutation(state(), 'save_settings', { settings: { timezone: 'Asia/Kolkata', timeFormat: '24h' } }, owner, now).state;
    expect(saved.settings).toMatchObject({ timezone: 'Asia/Kolkata', timeFormat: '24h' });
    expect(applyMutation(saved, 'save_settings', { settings: { timezone: 'UTC' } }, owner, now).state.settings.timeFormat).toBe('24h');
    expect(applyMutation(saved, 'save_settings', { settings: { timezone: 'UTC', timeFormat: '12h' } }, owner, now).state.settings.timeFormat).toBe('12h');
    expect(() => applyMutation(saved, 'save_settings', { settings: { timezone: 'UTC', timeFormat: 'invalid' } }, owner, now)).toThrow('time format');
    expect(() => applyMutation(saved, 'save_settings', { settings: { timezone: 'Not/AZone', timeFormat: '12h' } }, owner, now)).toThrow('time zone');
    expect(saved.settings.timezone).toBe('Asia/Kolkata');
  });
  it('saves and removes a favicon website on a synced account without changing its observed value', () => {
    const original = state();
    original.accounts[0] = { ...account, kind: 'evm', address: `0x${'1'.repeat(40)}`, source: 'debank', valuationMode: 'account_total', totalValueUsd: '80', totalObservedAt: now };
    const saved = applyMutation(original, 'save_account', { account: { ...original.accounts[0], websiteUrl: 'https://wio.io' } }, owner, now, true).state;
    expect(saved.accounts[0]).toMatchObject({ websiteUrl: 'https://wio.io', totalValueUsd: '80', totalObservedAt: now, source: 'debank' });
    expect(applyMutation(saved, 'save_account', { account: { ...saved.accounts[0], websiteUrl: null } }, owner, now, true).state.accounts[0].websiteUrl).toBeNull();
    expect(saved.observations).toEqual(original.observations);
  });
  it('archives an account without changing its existing history or source data', () => {
    const original = state();
    const result = applyMutation(original, 'archive_account', { id: account.id, version: 1 }, owner, now);
    expect(result.state.accounts[0]).toMatchObject({ archived: true, version: 2 });
    expect(original.accounts[0].archived).toBe(false);
    expect(result.reason).toBe('archive');
  });

  it('rejects editing a record version no longer current', () => {
    expect(() => applyMutation(state(), 'save_account', { account: { ...account, version: 0 } }, owner, now)).toThrow('changed');
  });

  it('does not allow a position to reference an account outside the portfolio', () => {
    expect(() => applyMutation(state(), 'save_position', { position: { id: crypto.randomUUID(), ownerId: owner, accountId: crypto.randomUUID(), version: 0 } }, owner, now)).toThrow();
  });

  it('rejects a manual observation dated in the future', () => {
    expect(() => applyMutation(state(), 'save_observation', { observation: { id: crypto.randomUUID(), accountId: account.id, positionId: null, observedAt: '2030-01-01T00:00:00Z', totalValueUsd: '100' } }, owner, now)).toThrow('future');
  });

  it('preserves the market price date when confirming a balance', () => {
    const original = state();
    const position: Position = { id: crypto.randomUUID(), ownerId: owner, accountId: account.id, instrumentId: null, name: 'USD', assetType: 'cash', kind: 'standard', direction: 'asset', quantity: '100', valuationMode: 'fx', currency: 'USD', manualUnitPrice: null, manualTotalValue: null, chainId: null, protocol: null, pool: null, observedAt: '2026-10-01T00:00:00Z', priceObservedAt: '2026-10-01T00:00:00Z', observationId: null, source: 'manual', stale: true, note: '', unlockAt: null, withdrawalRestriction: '', closed: false, version: 1 };
    original.positions.push(position);
    const updated = applyMutation(original, 'confirm_position', { id: position.id, version: 1 }, owner, now).state.positions[0];
    expect(updated.observedAt).toBe(now);
    expect(updated.priceObservedAt).toBe(position.priceObservedAt);
    expect(updated.version).toBe(2);
  });

  it('confirms a hand-entered total as current, which clears its stale status', () => {
    const original = state();
    const position: Position = { id: crypto.randomUUID(), ownerId: owner, accountId: account.id, instrumentId: null, name: 'Pre-IPO', assetType: 'private', kind: 'standard', direction: 'asset', quantity: null, valuationMode: 'manual_total', currency: 'USD', manualUnitPrice: null, manualTotalValue: '35000', chainId: null, protocol: null, pool: null, observedAt: '2026-01-01T00:00:00Z', priceObservedAt: '2026-01-01T00:00:00Z', observationId: null, source: 'manual', stale: false, note: '', unlockAt: null, withdrawalRestriction: '', closed: false, version: 1 };
    original.positions.push(position);
    const updated = applyMutation(original, 'confirm_position', { id: position.id, version: 1 }, owner, now).state.positions[0];
    expect(updated).toMatchObject({ observedAt: now, priceObservedAt: now, stale: false });
  });

  it('stores a small uploaded icon on a manual position and rejects other data URLs', () => {
    const original = state();
    const position: Position = { id: crypto.randomUUID(), ownerId: owner, accountId: account.id, instrumentId: null, name: 'Pre-IPO', assetType: 'private', kind: 'standard', direction: 'asset', quantity: null, valuationMode: 'manual_total', currency: 'USD', manualUnitPrice: null, manualTotalValue: '1', chainId: null, protocol: null, pool: null, observedAt: now, priceObservedAt: now, observationId: null, source: 'manual', stale: false, note: '', unlockAt: null, withdrawalRestriction: '', closed: false, version: 0 };
    const icon = 'data:image/png;base64,iVBORw0KGgo=';
    expect(applyMutation(original, 'save_position', { position: { ...position, iconUrl: icon } }, owner, now).state.positions[0].iconUrl).toBe(icon);
    for (const iconUrl of ['data:image/svg+xml;base64,PHN2Zz4=', 'https://untrusted.example/logo.png', `data:image/png;base64,${'A'.repeat(40_000)}`]) {
      expect(() => applyMutation(original, 'save_position', { position: { ...position, iconUrl } }, owner, now)).toThrow();
    }
  });

  it('does not label an edited manual total as an automatic source observation', () => {
    const data = state();
    data.accounts[0] = { ...account, kind: 'evm', address: `0x${'1'.repeat(40)}`, source: 'debank', valuationMode: 'account_total', totalValueUsd: '100', totalObservedAt: '2026-10-01T00:00:00Z' };
    expect(() => applyMutation(data, 'save_account', { account: { ...data.accounts[0], totalValueUsd: '999999' } }, owner, now, true)).toThrow('manual');
  });
});
