import type { BitcoinFormat, BitcoinScanMode } from './bitcoin.ts';
import type { CurrencyFormat, NumberFormat } from './decimal.ts';

export type DecimalString = string;
export const ASSET_TYPES = ['crypto', 'equity', 'fund', 'cash', 'private', 'other'] as const;
export const ACCOUNT_KINDS = ['bank', 'broker', 'exchange', 'evm', 'bitcoin', 'a2dao', 'other'] as const;
export const VALUATION_MODES = ['market', 'fx', 'manual_price', 'manual_total'] as const;
export const PRICE_REMINDERS = ['weekly', 'monthly', 'quarterly', 'yearly', 'never'] as const;
/** Economic role used for allocation, derived from the asset type: deposits and stablecoins are cash, funds are stocks. */
export const ASSET_CLASSES = ['cash', 'equity', 'crypto', 'private', 'other'] as const;
export const BALANCE_SOURCES = ['manual', 'debank', 'bitcoin', 'binance', 'romanson'] as const;
type BalanceSource = typeof BALANCE_SOURCES[number];
export type AssetType = typeof ASSET_TYPES[number];
export type AssetClass = typeof ASSET_CLASSES[number];
export type AccountKind = typeof ACCOUNT_KINDS[number];
export type ValuationMode = typeof VALUATION_MODES[number];
export type PriceReminder = typeof PRICE_REMINDERS[number];
export type Quality = 'complete' | 'mixed' | 'partial';

export interface Account {
  id: string;
  ownerId: string;
  name: string;
  /** A country code or "decentralized"; unset, the account kind decides (see `jurisdictionKey`). */
  jurisdiction?: string;
  websiteUrl?: string | null;
  kind: AccountKind;
  address: string | null;
  bitcoinXpub?: string;
  bitcoinScanMode?: BitcoinScanMode;
  binanceUid?: string;
  romansonLogin?: string;
  valuationMode: 'detailed' | 'account_total';
  source: BalanceSource;
  totalValueUsd: DecimalString | null;
  totalObservedAt: string | null;
  /** First unresolved DeBank page that reported zero without confirming the wallet was empty. */
  unverifiedZeroAt?: string;
  observationId: string | null;
  detailComplete: boolean;
  stale: boolean;
  archived: boolean;
  version: number;
}

export interface Instrument {
  id: string;
  assetType: AssetType;
  name: string;
  symbol: string;
  currency: string;
  quoteUnitFactor: DecimalString;
  provider: string | null;
  providerId: string | null;
  exchange: string | null;
  isin: string | null;
  chainId: string | null;
  contractAddress: string | null;
  native: boolean;
  iconUrl: string | null;
}

export interface Position {
  id: string;
  ownerId: string;
  accountId: string;
  instrumentId: string | null;
  privateInstrument?: Instrument;
  iconUrl?: string | null;
  protocolIconUrl?: string | null;
  /** Overrides the account's jurisdiction for this position. */
  jurisdiction?: string;
  /** Website whose favicon replaces the automatic icon of a manual position. */
  websiteUrl?: string | null;
  name: string;
  assetType: AssetType;
  kind: 'standard' | 'bank_deposit' | 'defi';
  direction: 'asset' | 'liability';
  quantity: DecimalString | null;
  valuationMode: ValuationMode;
  currency: string;
  manualUnitPrice: DecimalString | null;
  manualTotalValue: DecimalString | null;
  chainId: string | null;
  protocol: string | null;
  pool: string | null;
  observedAt: string;
  priceObservedAt: string | null;
  /** Omit to use the default for this asset type. */
  priceReminder?: PriceReminder;
  observationId: string | null;
  source: BalanceSource;
  stale: boolean;
  note: string;
  unlockAt: string | null;
  locked?: boolean;
  entryPrice?: DecimalString;
  feePercent?: DecimalString;
  profitFeePercent?: DecimalString;
  withdrawalRestriction: string;
  closed: boolean;
  version: number;
  breakdown?: { supplyUsd: DecimalString | null; debtUsd: DecimalString | null; rewardsUsd: DecimalString | null };
  /** DeBank's own value of a market-priced wallet holding at its last sync: the wallet remainder and a missing quote use it. */
  sourceValueUsd?: DecimalString;
}

export interface Quote {
  id: string;
  instrumentId: string | null;
  currency: string;
  price: DecimalString;
  kind: 'realtime' | 'delayed' | 'close' | 'fx';
  source: string;
  observedAt: string;
  fetchedAt: string;
  /** FX prices are USD per currency; date is independent of request time. */
  dataDate: string | null;
  stale: boolean;
}

export interface WalletBalanceProof {
  chainId: string;
  address: string;
  contractAddress: string | null;
  blockNumber: number;
  blockHash: string;
  previousQuantity: DecimalString | null;
  previousValueUsd: DecimalString;
  debankObservationId: string;
  /** Quantity at the original DeBank valuation, used across later checks. */
  sourceQuantity?: DecimalString | null;
}

export interface Observation {
  id: string;
  ownerId: string;
  accountId: string;
  positionId: string | null;
  source: BalanceSource;
  observedAt: string;
  fetchedAt: string;
  sourceAge: string | null;
  parserVersion: string;
  bitcoinFormats?: BitcoinFormat[];
  /** A reviewed bridge payout which retired the matching claim in a source snapshot. */
  bridgeSettlement?: {
    initiationTransactionHash?: string;
    transactionHash: string;
    withdrawalHash: string;
    blockNumber: number;
    blockHash: string;
    contractAddress: string;
    address: string;
    paidQuantity: DecimalString;
    previousQuantity: DecimalString;
    previousValueUsd: DecimalString;
    debankObservationId: string;
  };
  /** A previously reported wallet token was independently confirmed absent at a finalized block. */
  onchainZero?: WalletBalanceProof;
  onchainBalance?: WalletBalanceProof & { quantity: DecimalString };
  totalValueUsd: DecimalString | null;
  detailComplete: boolean;
  precision?: 'rounded' | 'exact' | 'less_than';
  roundingErrorUsd?: DecimalString | null;
}

export interface ValuedItem extends Pick<Observation, 'precision' | 'roundingErrorUsd'> {
  availability?: 'available' | 'locked' | 'unknown';
  key: string;
  accountId: string;
  accountName: string;
  accountKind: AccountKind;
  positionId: string | null;
  instrumentId: string | null;
  instrumentKey: string | null;
  name: string;
  assetType: AssetType;
  category: AssetType | 'deposits' | 'unallocated';
  /** Absent in snapshots saved before asset classes existed; see `itemAssetClass`. */
  assetClass?: AssetClass;
  kind: 'position' | 'account_total' | 'unallocated';
  direction: 'asset' | 'liability';
  chainId: string | null;
  protocol: string | null;
  valueUsd: DecimalString | null;
  quantity: DecimalString | null;
  unitPrice: DecimalString | null;
  quoteUnitFactor: DecimalString | null;
  fxRate: DecimalString | null;
  fxObservedAt?: string | null;
  fxDataDate?: string | null;
  currency: string;
  includedInTotal: boolean;
  includedInAllocation: boolean;
  observedAt: string | null;
  priceObservedAt: string | null;
  priceKind: Quote['kind'] | 'manual' | 'missing';
  source: 'manual' | 'debank' | 'market';
  /** The provider's balance needs a new sync, independently of its market price. */
  staleSyncedAmount?: boolean;
  /** Stale only because an exchange rate is out of date. */
  staleFxOnly?: boolean;
  stale: boolean;
}

export interface PortfolioValuation extends Pick<Observation, 'precision' | 'roundingErrorUsd'> {
  valueUsd: DecimalString;
  quality: Quality;
  valuedCount: number;
  totalCount: number;
  assetsUsd: DecimalString;
  liabilitiesUsd: DecimalString;
  compositionKey: string;
  latestObservedAt: string | null;
  items: ValuedItem[];
}

export interface ValuationGroup extends Pick<Observation, 'precision' | 'roundingErrorUsd'> {
  key: string;
  label: string;
  valueUsd: DecimalString;
  sharePercent: DecimalString | null;
  missingCount: number;
}

export interface Snapshot extends Omit<PortfolioValuation, 'items'> {
  id: string;
  ownerId: string;
  timestamp: string;
  reason: 'manual' | 'refresh' | 'daily' | 'archive' | 'import' | 'mode_change';
  idempotencyKey: string;
  calculationVersion: string;
  carryOnly: boolean;
  detailed: boolean;
  items: ValuedItem[];
  observationFingerprint?: string;
  summaries?: { accounts: ValuationGroup[]; categories: ValuationGroup[] };
}

export interface PortfolioSettings {
  timezone: string;
  timeFormat?: '12h' | '24h';
  numberFormat?: NumberFormat;
  currencyFormat?: CurrencyFormat;
  observationStartedAt: string | null;
}

/** Dated balances in a portable backup or demo session. Live clients load these per position. */
export interface TransferNote {
  label: string;
  relatedChainId?: string;
  relatedHash?: string;
}

export interface TokenTransfer {
  ownerNote?: TransferNote;
  chainId: string;
  contractAddress: string;
  transactionHash: string;
  logIndex: number;
  direction: 'sent' | 'received' | 'self';
  counterparty: string;
  quantity: string;
}

export interface SavedHoldingBalance {
  transfers?: TokenTransfer[];
  positionId: string;
  at: string;
  quantity: DecimalString;
  unitPriceUsd: DecimalString | null;
  valueUsd?: DecimalString | null;
  source: 'manual' | 'blockscout' | 'bitcoin';
}

export interface PortfolioData {
  walletTransfers?: import('./wallet-activity.ts').SavedWalletTransfer[];
  holdingHistory?: SavedHoldingBalance[];
  accounts: Account[];
  positions: Position[];
  instruments: Instrument[];
  quotes: Quote[];
  observations: Observation[];
  snapshots: Snapshot[];
  settings: PortfolioSettings;
}

export interface PortfolioExport extends PortfolioData {
  schemaVersion: 1;
  exportedAt: string;
}

export interface ValidationIssue {
  path: string;
  message: string;
}
