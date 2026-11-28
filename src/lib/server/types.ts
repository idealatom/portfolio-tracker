import type { Observation, PortfolioData } from '../domain/types.ts';
import type { RefreshProblem } from '../shared/refresh-errors.ts';
import type { Database } from './database.ts';
import type { EtherFiCashConfig } from './etherfi.ts';
import type { PageRenderer } from './renderer.ts';

export interface ServerConfig {
  /** The one password that opens this instance's portfolio in a browser. */
  password: string;
  /** The browser that reads wallet pages from DeBank. Without one, wallets are confirmed by hand. */
  renderer?: PageRenderer | null;
  bitcoinEsploraUrl?: string;
  etherFiCash?: EtherFiCashConfig;
}

/** The portfolio as the database stores it, with the version a change must name. */
export type StoredPortfolio = PortfolioData & { version: number };

/** What an account's balance sync needs from the refresh that runs it. */
export interface SyncContext {
  /** The portfolio the refresh commits; a sync records its observation and holdings here. */
  state: StoredPortfolio;
  rpc: Database;
  config: ServerConfig;
  transport: typeof fetch;
  errors: RefreshProblem[];
  /** The account was asked for by name: due times do not hold it back. */
  requested: boolean;
  /** Someone pressed refresh, rather than the schedule or opening the app. */
  manual: boolean;
  lease: { runId: string; leaseToken: string };
  /** Wallets beyond the browser's sync slots. */
  outsideSyncLimit: ReadonlySet<string>;
  /** When the refresh must be done, in epoch milliseconds. */
  deadline: number;
}

/** What a sync did: the observation it recorded, or that it was put off and whether the wallet keeps its turn. */
export type SyncOutcome = { observation?: Observation; deferred?: { nextAvailableAt?: string; keepTurn: boolean } };
