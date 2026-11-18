import type { PortfolioData } from '../domain/types.ts';
import type { PageRenderer } from './renderer.ts';

export interface ServerConfig {
  /** The one password that opens this instance's portfolio in a browser. */
  password: string;
  /** The browser that reads wallet pages from DeBank. Without one, wallets are confirmed by hand. */
  renderer?: PageRenderer | null;
  bitcoinEsploraUrl?: string;
}

/** The portfolio as the database stores it, with the version a change must name. */
export type StoredPortfolio = PortfolioData & { version: number };
