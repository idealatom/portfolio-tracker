import type { Account } from './types.ts';

/** How many wallets may sync with DeBank when the browser that reads it is metered. The local demo applies it too. */
export const DEBANK_SYNC_LIMIT = 10;
/** Open manual positions a portfolio holds at most; the database enforces the same number. */
export const MANUAL_POSITION_LIMIT = 200;
/** Bitcoin wallets a portfolio keeps active at most; archived wallets do not count. */
export const BITCOIN_WALLET_LIMIT = 10;
/** Agent access tokens an instance keeps at most; the database enforces the same number. */
export const AGENT_TOKEN_LIMIT = 10;

export function canSyncWallet(account: Account): boolean {
  return account.kind === 'evm' && account.source === 'debank' && !account.archived && account.syncPaused !== true;
}

/** A metered renderer uses the first slots in account ID order without changing saved preferences. */
export function walletsOutsideSyncLimit(accounts: Account[], limit: number | null): Set<string> {
  return new Set(limit === null ? [] : accounts.filter(canSyncWallet)
    .sort((left, right) => left.id.localeCompare(right.id)).slice(limit).map(account => account.id));
}

export function accountWithAddress(account: Account, accounts: Account[]): Account | undefined {
  if (account.kind !== 'evm' || !account.address) return undefined;
  const address = account.address.toLowerCase();
  return accounts.find(other => other.id !== account.id && other.ownerId === account.ownerId && other.address?.toLowerCase() === address);
}

const nameKey = (name: string) => name.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();

export function accountsWithSameName(account: Account, accounts: Account[]): Account[] {
  const name = nameKey(account.name);
  return name ? accounts.filter(other => other.id !== account.id && other.ownerId === account.ownerId && nameKey(other.name) === name) : [];
}

export function duplicateAddressMessage(account: Account): string {
  return `This address already exists as “${account.name}”${account.archived ? ' (archived). Restore or delete that account from Accounts.' : '. Use the existing account instead.'}`;
}
