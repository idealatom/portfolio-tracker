import { describe, expect, it } from 'vitest';
import { applyMutation } from '../../src/lib/shared/operations.ts';
import { newInstrument } from '../../src/lib/domain/records.ts';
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
    const styled = applyMutation(saved, 'save_settings', { settings: { timezone: 'UTC', numberFormat: 'space_comma', currencyFormat: 'code_after' } }, owner, now).state;
    expect(styled.settings).toMatchObject({ timeFormat: '24h', numberFormat: 'space_comma', currencyFormat: 'code_after' });
    expect(applyMutation(styled, 'save_settings', { settings: { timezone: 'UTC' } }, owner, now).state.settings).toMatchObject({ numberFormat: 'space_comma', currencyFormat: 'code_after' });
    expect(() => applyMutation(saved, 'save_settings', { settings: { timezone: 'UTC', numberFormat: 'invalid' } }, owner, now)).toThrow('number format');
    expect(() => applyMutation(saved, 'save_settings', { settings: { timezone: 'UTC', currencyFormat: 'invalid' } }, owner, now)).toThrow('currency format');
    expect(saved.settings.timezone).toBe('Asia/Kolkata');
  });
  it('saves and removes a favicon website on a synced account without changing its observed value', () => {
    const original = state();
    original.accounts[0] = { ...account, kind: 'evm', address: `0x${'1'.repeat(40)}`, source: 'debank', valuationMode: 'account_total', totalValueUsd: '80', totalObservedAt: now };
    const saved = applyMutation(original, 'save_account', { account: { ...original.accounts[0], websiteUrl: 'https://wio.io' } }, owner, now, { walletLimit: 10 }).state;
    expect(saved.accounts[0]).toMatchObject({ websiteUrl: 'https://wio.io', totalValueUsd: '80', totalObservedAt: now, source: 'debank' });
    expect(applyMutation(saved, 'save_account', { account: { ...saved.accounts[0], websiteUrl: null } }, owner, now, { walletLimit: 10 }).state.accounts[0].websiteUrl).toBeNull();
    expect(saved.observations).toEqual(original.observations);
  });
  it('archives an account without changing its existing history or source data', () => {
    const original = state();
    const result = applyMutation(original, 'archive_account', { id: account.id, version: 1 }, owner, now);
    expect(result.state.accounts[0]).toMatchObject({ archived: true, version: 2 });
    expect(original.accounts[0].archived).toBe(false);
    expect(result.reason).toBe('archive');
  });

  it('deletes an account with its positions and their observations, and leaves other accounts alone', () => {
    const other: Account = { ...account, id: '33333333-3333-4333-8333-333333333333', name: 'Other' };
    const base = { ownerId: owner, instrumentId: null, assetType: 'cash', kind: 'standard', direction: 'asset', quantity: '1', valuationMode: 'fx', currency: 'USD', manualUnitPrice: null, manualTotalValue: null, chainId: null, protocol: null, pool: null, observedAt: now, priceObservedAt: null, observationId: null, source: 'manual', stale: false, note: '', unlockAt: null, withdrawalRestriction: '', closed: false, version: 1 } as const;
    const kept = { ...base, id: '44444444-4444-4444-8444-444444444444', accountId: other.id, name: 'Kept' } as Position;
    const gone = { ...base, id: '55555555-5555-4555-8555-555555555555', accountId: account.id, name: 'Gone', closed: true } as Position;
    const observation = (id: string, accountId: string, positionId: string | null) => ({ id, ownerId: owner, accountId, positionId, source: 'manual' as const, observedAt: now, fetchedAt: now, sourceAge: null, parserVersion: 'manual-v1', totalValueUsd: '1', detailComplete: false });
    const original = { ...state(), accounts: [{ ...account, archived: true }, other], positions: [kept, gone], observations: [observation('66666666-6666-4666-8666-666666666666', account.id, null), observation('77777777-7777-4777-8777-777777777777', account.id, gone.id), observation('88888888-8888-4888-8888-888888888888', other.id, kept.id)] };
    const result = applyMutation(original, 'delete_account', { id: account.id, version: 1 }, owner, now);
    expect(result.state.accounts.map((row) => row.id)).toEqual([other.id]);
    expect(result.state.positions.map((row) => row.id)).toEqual([kept.id]);
    expect(result.state.observations.map((row) => row.id)).toEqual(['88888888-8888-4888-8888-888888888888']);
    expect(result.reason).toBe('archive');
    expect(original.accounts).toHaveLength(2);
    expect(() => applyMutation(original, 'delete_account', { id: account.id, version: 0 }, owner, now)).toThrow('changed');
    expect(() => applyMutation(original, 'delete_account', { id: '99999999-9999-4999-8999-999999999999', version: 1 }, owner, now)).toThrow('not found');
  });

  it('keeps manual and archived wallets outside the sync limit and frees a slot by turning a wallet manual', () => {
    const wallet = (index: number, options: Partial<Account> = {}): Account => ({
      ...account, id: `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`, kind: 'evm', source: 'debank', address: `0x${String(index).padStart(40, '0')}`, ...options
    });
    const active = Array.from({ length: 10 }, (_, index) => wallet(index + 1));
    const original = { ...state(), accounts: [...active, wallet(11, { archived: true })] };
    const save = (data: PortfolioData, next: Account, configured = true) => applyMutation(data, 'save_account', { account: next }, owner, now, configured ? { walletLimit: 10 } : null).state;
    // A portfolio already past the limit, after switching to a metered renderer, can still be edited.
    const switchToCloudflare = { ...state(), accounts: [...active, wallet(11), wallet(12), account] };
    const renamed = save(switchToCloudflare, { ...account, name: 'Renamed bank' });
    expect(renamed.accounts[12].name).toBe('Renamed bank');
    const windingDown = save(renamed, { ...renamed.accounts[0], source: 'manual' });
    expect(windingDown.accounts.filter(row => row.source === 'debank')).toHaveLength(11);
    expect(save(windingDown, { ...windingDown.accounts[11], name: 'Renamed wallet' }).accounts[11].name).toBe('Renamed wallet');
    expect(() => save(windingDown, { ...windingDown.accounts[0], source: 'debank' })).toThrow('Switch another wallet to Manual');

    // At the limit, a new or restored DeBank wallet waits for a wallet to turn manual.
    const manual = save(original, wallet(12, { source: 'manual', version: 0 }));
    expect(() => save(manual, wallet(13, { version: 0 }))).toThrow('Switch another wallet to Manual');
    expect(() => save(manual, { ...manual.accounts[10], archived: false })).toThrow('Switch another wallet to Manual');
    const freed = save(manual, { ...manual.accounts[0], source: 'manual' });
    expect(save(freed, { ...freed.accounts[11], source: 'debank' }).accounts.filter(row => row.source === 'debank' && !row.archived)).toHaveLength(10);
    // A browser that nothing meters lets any number of wallets sync.
    const unmetered = applyMutation(manual, 'save_account', { account: wallet(13, { version: 0 }) }, owner, now, { walletLimit: null }).state;
    expect(unmetered.accounts.filter(row => row.source === 'debank' && !row.archived)).toHaveLength(11);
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

  it('confirms the entry price of a holding without a market quote', () => {
    const original = state();
    const position: Position = { id: crypto.randomUUID(), ownerId: owner, accountId: account.id, instrumentId: null, name: 'Seed token', assetType: 'crypto', kind: 'standard', direction: 'asset', quantity: '10', valuationMode: 'market', entryPrice: '2', privateInstrument: newInstrument({ id: crypto.randomUUID(), assetType: 'crypto', name: 'Seed token', symbol: 'SEED', provider: 'coingecko', providerId: 'seed-token' }), currency: 'USD', manualUnitPrice: null, manualTotalValue: null, chainId: null, protocol: null, pool: null, observedAt: '2026-01-01T00:00:00Z', priceObservedAt: '2026-01-01T00:00:00Z', observationId: null, source: 'manual', stale: false, note: '', unlockAt: null, withdrawalRestriction: '', closed: false, version: 1 };
    original.positions.push(position);
    const updated = applyMutation(original, 'confirm_position', { id: position.id, version: 1 }, owner, now).state.positions[0];
    expect(updated).toMatchObject({ observedAt: now, priceObservedAt: now });
  });

  it('saves a website for a manual asset icon and rejects unsafe addresses', () => {
    const original = state();
    const position: Position = { id: crypto.randomUUID(), ownerId: owner, accountId: account.id, instrumentId: null, name: 'Pre-IPO', assetType: 'private', kind: 'standard', direction: 'asset', quantity: null, valuationMode: 'manual_total', currency: 'USD', manualUnitPrice: null, manualTotalValue: '1', chainId: null, protocol: null, pool: null, observedAt: now, priceObservedAt: now, observationId: null, source: 'manual', stale: false, note: '', unlockAt: null, withdrawalRestriction: '', closed: false, version: 0 };
    expect(applyMutation(original, 'save_position', { position: { ...position, websiteUrl: 'https://ymtc.com' } }, owner, now).state.positions[0].websiteUrl).toBe('https://ymtc.com');
    for (const websiteUrl of ['http://ymtc.com', 'javascript:alert(1)', 'https://user:secret@ymtc.com']) {
      expect(() => applyMutation(original, 'save_position', { position: { ...position, websiteUrl } }, owner, now)).toThrow();
    }
  });

  it('does not label an edited manual total as an automatic source observation', () => {
    const data = state();
    data.accounts[0] = { ...account, kind: 'evm', address: `0x${'1'.repeat(40)}`, source: 'debank', valuationMode: 'account_total', totalValueUsd: '100', totalObservedAt: '2026-10-01T00:00:00Z' };
    expect(() => applyMutation(data, 'save_account', { account: { ...data.accounts[0], totalValueUsd: '999999' } }, owner, now, { walletLimit: 10 })).toThrow('manual');
  });
});
