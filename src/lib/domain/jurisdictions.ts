import { Decimal } from './decimal.ts';
import { countryName } from './countries.ts';
import { aggregatePrecision } from './valuation.ts';
import type { Account, PortfolioData, PortfolioValuation, Position, ValuedItem } from './types.ts';

/** Explicit jurisdictions take precedence; unassigned crypto and wallet totals form a decentralised group. */
export function jurisdictionKey(position?: Position, account?: Account): string {
  return position?.countryCode ?? account?.countryCode
    ?? (position?.assetType === 'crypto' || !position && (account?.kind === 'evm' || account?.kind === 'bitcoin')
      ? 'decentralised' : 'unspecified');
}

/** Allocate the current net valuation, including signed liabilities and the unattributed part of account totals. */
export function jurisdictionBalances(data: PortfolioData, valuation: PortfolioValuation) {
  const accounts = new Map(data.accounts.map(account => [account.id, account]));
  const positions = new Map(data.positions.map(position => [position.id, position]));
  const unknownTotals = new Set(valuation.items.filter(item => item.kind === 'account_total' && item.valueUsd === null).map(item => item.accountId));
  const groups = new Map<string, ValuedItem[]>();
  for (const item of valuation.items) {
    // With no account total, its itemized preview does not contribute to the portfolio value.
    if (unknownTotals.has(item.accountId) ? !item.includedInTotal : !item.includedInAllocation) continue;
    const key = jurisdictionKey(item.positionId ? positions.get(item.positionId) : undefined, accounts.get(item.accountId));
    const group = groups.get(key);
    if (group) group.push(item);
    else groups.set(key, [item]);
  }
  const total = new Decimal(valuation.valueUsd);
  return [...groups].map(([key, items]) => {
    const valued = items.filter(item => item.valueUsd !== null);
    const value = valued.reduce((sum, item) => sum.plus(item.valueUsd!), new Decimal(0));
    const missing = items.length - valued.length;
    const share = valuation.quality !== 'partial' && !total.isZero() && !missing ? value.div(total).times(100) : null;
    return { key, label: key === 'decentralised' ? 'Decentralised' : countryName(key) || 'Unspecified', value: valued.length ? value : null, share, missing, ...aggregatePrecision(valued) };
  }).sort((a, b) => a.value && b.value ? b.value.cmp(a.value) || a.label.localeCompare(b.label) : a.value ? -1 : b.value ? 1 : a.label.localeCompare(b.label));
}
