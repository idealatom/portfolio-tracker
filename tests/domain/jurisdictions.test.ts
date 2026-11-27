import { describe, expect, it } from 'vitest';
import { DECENTRALIZED, isJurisdiction, jurisdictionKey, jurisdictionOptions, normalizeJurisdiction, UNSPECIFIED } from '../../src/lib/domain/jurisdictions.ts';
import type { Account } from '../../src/lib/domain/types.ts';

const account = (kind: Account['kind'], jurisdiction?: string) => ({ kind, jurisdiction });

describe('jurisdictions', () => {
  it('takes the position’s own, then the account’s, then the account kind’s default', () => {
    expect(jurisdictionKey({ jurisdiction: 'PT' }, account('bank', 'FR'))).toBe('PT');
    expect(jurisdictionKey({}, account('bank', 'FR'))).toBe('FR');
    expect(jurisdictionKey(undefined, account('bank', 'FR'))).toBe('FR');
    expect(jurisdictionKey({}, account('evm'))).toBe(DECENTRALIZED);
    expect(jurisdictionKey(undefined, account('bitcoin'))).toBe(DECENTRALIZED);
    // An exchange holds its crypto in custody, so it is not decentralized by default.
    expect(jurisdictionKey({}, account('exchange'))).toBe(UNSPECIFIED);
    expect(jurisdictionKey({}, undefined)).toBe(UNSPECIFIED);
  });

  it('stores country codes and "decentralized" but never "unspecified"', () => {
    expect(isJurisdiction('CY')).toBe(true);
    expect(isJurisdiction(DECENTRALIZED)).toBe(true);
    expect(isJurisdiction(UNSPECIFIED)).toBe(false);
    expect(isJurisdiction('cy')).toBe(false);
    expect(isJurisdiction('XX')).toBe(false);
    expect(normalizeJurisdiction(' ae ')).toBe('AE');
    expect(normalizeJurisdiction('DECENTRALIZED')).toBe(DECENTRALIZED);
  });

  it('lists "Decentralized" first and the countries by name', () => {
    expect(jurisdictionOptions[0]).toEqual({ value: DECENTRALIZED, label: 'Decentralized' });
    const countries = jurisdictionOptions.slice(1).map(option => option.label);
    expect(countries).toEqual([...countries].sort((a, b) => a.localeCompare(b, 'en')));
    expect(countries).toHaveLength(249);
  });
});
