import { describe, expect, it } from 'vitest';
import { checksumAddress, instrumentIdentity, normalizeAddress, validateAccount, validatePosition } from '../../src/lib/domain/validation.ts';
import type { Account, Instrument, Position } from '../../src/lib/domain/types.ts';

const address = '0x52908400098527886E0F7030069857D2E4169EE7';
const instrument: Instrument = { id: 'i', assetType: 'crypto', name: 'Token', symbol: 'SAME', currency: 'USD', quoteUnitFactor: '1', provider: null, providerId: null, exchange: null, isin: null, chainId: '1', contractAddress: address, native: false, iconUrl: null };
const account: Account = { id: 'a', ownerId: 'u', name: 'Wallet', kind: 'evm', address, valuationMode: 'detailed', source: 'manual', totalValueUsd: null, totalObservedAt: null, observationId: null, detailComplete: false, stale: false, archived: false, version: 1 };
const position: Position = { id: 'p', ownerId: 'u', accountId: 'a', instrumentId: null, name: 'Cash', assetType: 'cash', kind: 'standard', direction: 'asset', quantity: '3500', valuationMode: 'fx', currency: 'THB', manualUnitPrice: null, manualTotalValue: null, chainId: null, protocol: null, pool: null, observedAt: '2026-10-09T00:00:00Z', priceObservedAt: null, observationId: null, source: 'manual', stale: false, note: '', unlockAt: null, withdrawalRestriction: '', closed: false, version: 1 };

describe('identity and authoritative validation', () => {
  it('accepts optional account websites and rejects unsafe or malformed URLs', () => {
    for (const websiteUrl of ['https://wio.io/accounts?private=value', null, undefined]) expect(validateAccount({ ...account, websiteUrl } as Account, [])).toEqual([]);
    for (const websiteUrl of ['javascript:alert(1)', 'http://wio.io', 'https://user:password@wio.io', 'not a URL']) expect(validateAccount({ ...account, websiteUrl } as Account, [])).toContainEqual(expect.objectContaining({ path: 'websiteUrl' }));
  });
  it('normalizes an EVM address and prevents same-user case duplicates, including archives', () => {
    expect(normalizeAddress(address)).toBe(address.toLowerCase());
    expect(checksumAddress(address.toLowerCase())).toBe(address);
    expect(() => normalizeAddress('0x123')).toThrow();
    expect(validateAccount({ ...account, id: 'b', address: address.toLowerCase() }, [{ ...account, archived: true }])).toEqual(expect.arrayContaining([expect.objectContaining({ path: 'address' })]));
    expect(validateAccount({ ...account, ownerId: 'other' }, [account])).toEqual([]);
  });

  it('keeps chain and exchange identities separate and never identifies crypto by ticker', () => {
    expect(instrumentIdentity(instrument)).not.toBe(instrumentIdentity({ ...instrument, chainId: '8453' }));
    expect(() => instrumentIdentity({ ...instrument, chainId: null, contractAddress: null })).toThrow();
    expect(instrumentIdentity({ ...instrument, contractAddress: null, native: true })).toBe('native:1');
    const equity = { ...instrument, assetType: 'equity' as const, chainId: null, contractAddress: null, exchange: 'XNYS', providerId: 'ABC', currency: 'USD' };
    expect(instrumentIdentity(equity)).not.toBe(instrumentIdentity({ ...equity, exchange: 'XHKG', currency: 'HKD' }));
  });

  it('accepts supported ISO currency independently of provider FX coverage and rejects personal FX', () => {
    for (const currency of ['JPY', 'CHF', 'CAD', 'THB']) expect(validatePosition({ ...position, currency }, [])).toEqual([]);
    expect(validatePosition({ ...position, valuationMode: 'manual_total', manualTotalValue: '100' }, []).length).toBeGreaterThan(0);
    expect(validatePosition({ ...position, kind: 'bank_deposit', manualUnitPrice: '1' }, []).length).toBeGreaterThan(0);
    expect(validatePosition({ ...position, currency: 'ZZZ' }, []).length).toBeGreaterThan(0);
    expect(validatePosition({ ...position, currency: 'XAU' }, []).length).toBeGreaterThan(0);
    const cash = { ...instrument, assetType: 'cash' as const, currency: 'USD', chainId: null, contractAddress: null };
    expect(validatePosition({ ...position, privateInstrument: cash }, []).length).toBeGreaterThan(0);
  });

  it('rejects malformed decimals, negative liabilities, offsetless dates and incompatible modes', () => {
    for (const quantity of ['NaN', 'Infinity', '1e20', '1,2', '-10', '']) expect(validatePosition({ ...position, quantity }, []).length).toBeGreaterThan(0);
    expect(validatePosition({ ...position, observedAt: '2026-10-09T12:00:00' }, []).length).toBeGreaterThan(0);
    expect(validatePosition({ ...position, currency: 'USD', assetType: 'other', valuationMode: 'manual_total', quantity: null, manualTotalValue: '20' }, [])).toEqual([]);
    expect(validatePosition({ ...position, closed: 'false' as unknown as boolean }, []).length).toBeGreaterThan(0);
    expect(() => instrumentIdentity({ ...instrument, native: 'false' as unknown as boolean, contractAddress: null })).toThrow();
  });
});
