import { describe, expect, it } from 'vitest';
import { buildAccount, buildPosition, portfolioTools } from '../../src/lib/server/agent-tools.ts';
import type { Account, Instrument, PortfolioData, Position } from '../../src/lib/domain/types.ts';

const owner = '11111111-1111-4111-8111-111111111111';
const bankId = '22222222-2222-4222-8222-222222222222';
const positionId = '33333333-3333-4333-8333-333333333333';
const now = '2026-11-14T12:00:00.000Z';
const checked = '2026-11-01T10:00:00.000Z';
const noStock = async (): Promise<Instrument> => { throw new Error('no lookup expected'); };

const bank = (): Account => ({ id: bankId, ownerId: owner, name: 'Bank', kind: 'bank', address: null, valuationMode: 'detailed', source: 'manual', totalValueUsd: null, totalObservedAt: null, observationId: null, detailComplete: true, stale: false, archived: false, version: 1 });
const cash = (overrides: Partial<Position> = {}): Position => ({ id: positionId, ownerId: owner, accountId: bankId, instrumentId: null, name: 'EUR cash', assetType: 'cash', kind: 'standard', direction: 'asset', quantity: '1000', valuationMode: 'fx', currency: 'EUR', manualUnitPrice: null, manualTotalValue: null, chainId: null, protocol: null, pool: null, observedAt: checked, priceObservedAt: null, observationId: null, source: 'manual', stale: true, note: '', unlockAt: null, withdrawalRestriction: '', closed: false, version: 4, locked: false, ...overrides });
const data = (positions: Position[] = [cash()], instruments: Instrument[] = []): PortfolioData => ({ accounts: [bank()], positions, instruments, quotes: [], observations: [], snapshots: [], settings: { timezone: 'UTC', observationStartedAt: null } });
const build = (args: Record<string, unknown>, portfolio = data()) => buildPosition(args, portfolio, now, noStock);

describe('agent position patches', () => {
  it('keeps when a balance was checked if only its description changes', async () => {
    const position = await build({ id: positionId, note: 'Joint account' });
    expect(position).toMatchObject({ note: 'Joint account', observedAt: checked, stale: true, quantity: '1000', version: 4 });
  });

  it('records a new check time when the balance changes or a date is given', async () => {
    expect(await build({ id: positionId, quantity: '1200' })).toMatchObject({ quantity: '1200', observedAt: now, stale: false });
    expect(await build({ id: positionId, asOf: '2026-11-10' })).toMatchObject({ observedAt: '2026-11-10T12:00:00.000Z', stale: false });
    await expect(build({ id: positionId, asOf: '2026-12-01' })).rejects.toThrow(/future/);
  });

  it('creates deposits with the form defaults and dated locks', async () => {
    const position = await build({ accountId: bankId, type: 'deposit', currency: 'usd', quantity: '5000', unlockDate: '2027-05-01' });
    expect(position).toMatchObject({ name: 'USD deposit', assetType: 'cash', kind: 'bank_deposit', valuationMode: 'fx', locked: true, unlockAt: '2027-05-01T00:00:00.000Z', ownerId: owner, version: 0 });
    expect(await build({ id: positionId, locked: false })).toMatchObject({ locked: false, unlockAt: null });
  });

  it('values cash only at the exchange rate', async () => {
    await expect(build({ id: positionId, unitPrice: '2' })).rejects.toThrow(/quantity, not unitPrice/);
    await expect(build({ id: positionId, valuation: 'manual_total' })).rejects.toThrow(/exchange rate/);
  });

  it('infers manual valuation from the value an agent gives', async () => {
    const privateDeal = await build({ accountId: bankId, type: 'private', name: 'Seed round', totalValue: '25000' });
    expect(privateDeal).toMatchObject({ valuationMode: 'manual_total', manualTotalValue: '25000', quantity: null, currency: 'USD' });
    const watch = await build({ accountId: bankId, type: 'other', name: 'Watch', quantity: '1', unitPrice: '1200.50' });
    expect(watch).toMatchObject({ valuationMode: 'manual_price', manualUnitPrice: '1200.50' });
    await expect(build({ accountId: bankId, type: 'private', name: 'Fund', totalValue: '10', quantity: '3' })).rejects.toThrow(/no quantity/);
  });

  it('switches an existing position to another valuation and clears fields that no longer apply', async () => {
    const other = cash({ name: 'Car', assetType: 'other', valuationMode: 'manual_price', quantity: '1', manualUnitPrice: '20000', currency: 'USD', priceObservedAt: checked });
    const updated = await build({ id: positionId, totalValue: '18000' }, data([other]));
    expect(updated).toMatchObject({ valuationMode: 'manual_total', manualTotalValue: '18000', manualUnitPrice: null, quantity: null, priceObservedAt: now });
  });

  it('uses a shared market instrument for a known ERC-20 token', async () => {
    const usdc: Instrument = { id: 'defillama:8453:0x833589fcd6edb6e08f4c7c32d4f71b54bda02913', assetType: 'crypto', name: 'USDC', symbol: 'USDC', currency: 'USD', quoteUnitFactor: '1', provider: 'defillama', providerId: 'base:0x833589fcd6edb6e08f4c7c32d4f71b54bda02913', exchange: null, isin: null, chainId: '8453', contractAddress: '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913', native: false, iconUrl: null };
    const position = await build({ accountId: bankId, type: 'crypto', chainId: '8453', contractAddress: '0x833589FCD6EDB6E08F4C7C32D4F71B54BDA02913', quantity: '250' }, data([], [usdc]));
    expect(position).toMatchObject({ instrumentId: usdc.id, valuationMode: 'market', name: 'USDC', chainId: '8453', privateInstrument: undefined });
  });

  it('records an unlisted security by symbol and exchange without a lookup', async () => {
    const position = await build({ accountId: bankId, type: 'stock', symbol: 'XYZ', exchange: 'otc', quantity: '3', unitPrice: '12', currency: 'EUR' });
    expect(position).toMatchObject({ assetType: 'equity', valuationMode: 'manual_price', name: 'XYZ', privateInstrument: { symbol: 'XYZ', exchange: 'OTC', currency: 'EUR' } });
  });

  it('looks up a ticker and takes its currency and name', async () => {
    const listed: Instrument = { id: 'yahoo:SAP.DE', assetType: 'equity', name: 'SAP SE', symbol: 'SAP', currency: 'EUR', quoteUnitFactor: '1', provider: 'yahoo', providerId: 'SAP.DE', exchange: 'GER', isin: null, chainId: null, contractAddress: null, native: false, iconUrl: null };
    const portfolio = data();
    const position = await buildPosition({ accountId: bankId, type: 'stock', symbol: 'SAP.DE', quantity: '4' }, portfolio, now, async () => listed);
    expect(position).toMatchObject({ instrumentId: 'yahoo:SAP.DE', currency: 'EUR', name: 'SAP SE', valuationMode: 'market' });
    expect(portfolio.instruments).toContain(listed);
  });

  it('records a DeFi position with its chain and protocol', async () => {
    const position = await build({ accountId: bankId, type: 'defi', name: 'USDC lending', protocol: 'Aave', chainId: '1', totalValue: '-50' });
    expect(position).toMatchObject({ assetType: 'crypto', kind: 'defi', valuationMode: 'manual_total', manualTotalValue: '-50', protocol: 'Aave', chainId: '1' });
  });

  it('refuses closed, synced and unknown positions and archived accounts', async () => {
    await expect(build({ id: positionId, quantity: '1' }, data([cash({ closed: true })]))).rejects.toThrow(/closed/);
    await expect(build({ id: positionId, quantity: '1' }, data([cash({ source: 'debank' })]))).rejects.toThrow(/DeBank/);
    await expect(build({ id: positionId, quantity: '1' }, data([cash({ source: 'binance' })]))).rejects.toThrow(/Binance/);
    await expect(build({ id: '99999999-9999-4999-8999-999999999999' })).rejects.toThrow(/not found/);
    const archived = { ...data(), accounts: [{ ...bank(), archived: true }] };
    await expect(build({ accountId: bankId, type: 'cash', quantity: '1' }, archived)).rejects.toThrow(/active account/);
    await expect(build({ accountId: bankId, quantity: '1' })).rejects.toThrow(/type is required/);
  });

  it('accepts JSON numbers as exact decimals and rejects malformed amounts', async () => {
    expect((await build({ id: positionId, quantity: 0.1 })).quantity).toBe('0.1');
    expect((await build({ id: positionId, quantity: 1e21 })).quantity).toBe('1000000000000000000000');
    await expect(build({ id: positionId, quantity: '1,5' })).rejects.toThrow(/decimal/);
    await expect(build({ id: positionId, quantity: -1 })).rejects.toThrow(/nonnegative/);
  });
});

it('reports unknown value for a Binance account awaiting its first sync', async () => {
  const state = data([]);
  state.accounts = [{ ...bank(), kind: 'exchange', source: 'binance', detailComplete: false, stale: true }];
  const tools = portfolioTools({
    portfolio: async () => ({ state, version: 1 }),
    call: async () => { throw new Error('Unexpected mutation'); }
  }, 'read', () => now);
  const result = await tools.find(tool => tool.name === 'get_portfolio')!.run({});
  expect(result).toMatchObject({ accounts: [{ valueUsd: null, sync: 'binance' }] });
});

describe('agent account patches', () => {
  it('creates wallets with a normalized address and keeps type and address fixed', () => {
    const wallet = buildAccount({ name: 'Main wallet', kind: 'evm', address: '0x' + 'AB'.repeat(20) }, data(), now);
    expect(wallet).toMatchObject({ kind: 'evm', address: '0x' + 'ab'.repeat(20), source: 'manual', valuationMode: 'detailed', version: 0 });
    expect(() => buildAccount({ name: 'Wallet', kind: 'evm' }, data(), now)).toThrow(/address/);
    expect(() => buildAccount({ name: 'Bank', address: '0x' + '1'.repeat(40) }, data(), now)).toThrow(/Only EVM/);
    expect(() => buildAccount({ id: bankId, kind: 'broker' }, data(), now)).toThrow(/cannot change/);
  });

  it('sets a jurisdiction in any letter case and clears it with null', async () => {
    expect(buildAccount({ id: bankId, jurisdiction: 'cy' }, data(), now).jurisdiction).toBe('CY');
    const portfolio = data([cash({ jurisdiction: 'PT' })]);
    expect(await build({ id: positionId, jurisdiction: 'Decentralized' }, portfolio)).toMatchObject({ jurisdiction: 'decentralized' });
    expect(await build({ id: positionId, jurisdiction: null }, portfolio)).not.toHaveProperty('jurisdiction');
    expect(await build({ id: positionId, note: 'Kept' }, portfolio)).toMatchObject({ jurisdiction: 'PT' });
    await expect(build({ id: positionId, jurisdiction: 'XX' }, portfolio)).rejects.toThrow(/country code/);
  });

  it('records a manual wallet total only for wallets valued by their total', () => {
    expect(() => buildAccount({ id: bankId, totalValueUsd: '10' }, data(), now)).toThrow(/account_total/);
    const portfolio = data([]);
    portfolio.accounts.push({ ...bank(), id: '44444444-4444-4444-8444-444444444444', kind: 'evm', address: '0x' + '1'.repeat(40), valuationMode: 'account_total' });
    expect(buildAccount({ id: '44444444-4444-4444-8444-444444444444', totalValueUsd: 1234.5 }, portfolio, now)).toMatchObject({ totalValueUsd: '1234.5', totalObservedAt: now });
  });

  it('renames without touching other fields', () => {
    expect(buildAccount({ id: bankId, name: '  Wio  ' }, data(), now)).toEqual({ ...bank(), name: 'Wio' });
  });
});
