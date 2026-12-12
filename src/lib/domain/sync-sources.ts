import type { Account, AccountKind } from './types.ts';

/** A source that keeps an account's balances for it. Every other account is kept by hand ('manual'). */
export type SyncSource = Exclude<Account['source'], 'manual'>;

/**
 * What every balance sync has in common. Each reads a different service, implemented on the server, but they all
 * keep one type of account, own that account's positions while on, and hand them over when the account turns manual.
 */
export interface SyncSourceInfo {
  /** The one account type this source keeps. */
  kind: AccountKind;
  /** The service's name, as in "Sync DeBank". */
  provider: string;
  /** What the sync reads, as the account form explains it. */
  reads: string;
}

export const SYNC_SOURCES = {
  debank: { kind: 'evm', provider: 'DeBank', reads: 'Reads the public DeBank portfolio of this address.' },
  bitcoin: { kind: 'bitcoin', provider: 'Bitcoin', reads: 'Scans the key’s receive and change addresses for confirmed BTC through a public explorer, which sees those addresses.' },
  binance: { kind: 'exchange', provider: 'Binance', reads: 'Reads Spot, Funding and Simple Earn balances with a read-only API key.' },
  ownit: { kind: 'a2dao', provider: 'OwnIt', reads: 'Reads open investments, quotes and the available USD balance directly from OwnIt.' }
} as const satisfies Record<SyncSource, SyncSourceInfo>;

export const SYNC_SOURCE_IDS = Object.keys(SYNC_SOURCES) as SyncSource[];

/** The sync an account type can use, if any. */
export function syncSourceFor(kind: AccountKind): SyncSource | null {
  return SYNC_SOURCE_IDS.find(source => SYNC_SOURCES[source].kind === kind) ?? null;
}

export function isSynced<T extends Pick<Account, 'source'>>(account: T): account is T & { source: SyncSource } {
  return Object.hasOwn(SYNC_SOURCES, account.source);
}

/** DeBank reports a wallet total separately. Other syncs derive the balance entirely from positions. */
export function syncsByPosition<T extends Pick<Account, 'source'>>(item: T): item is T & { source: Exclude<SyncSource, 'debank'> } {
  return isSynced(item) && item.source !== 'debank';
}
