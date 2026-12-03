export interface WalletActivityCursor { at: string; chainId: string; txHash: string }
export interface WalletMovement {
  logIndex: number;
  tokenId: string;
  symbol: string;
  rawQuantity: string;
  quantity: string | null;
  from: string;
  to: string;
  fromAccountId?: string;
  toAccountId?: string;
}
export interface WalletTransferLog extends WalletActivityCursor, WalletMovement {
  blockHash: string;
  blockNumber: number;
}
export interface SavedWalletTransfer extends WalletTransferLog {
  accountId: string;
  walletAddress: string;
}
export interface WalletActivity {
  events: (WalletActivityCursor & { blockNumber: number; movements: WalletMovement[] })[];
  nextBefore: WalletActivityCursor | null;
  scans: { accountId: string; chainId: string; checkedAt: string|null; completeThrough: string|null; pending: boolean; error: string|null }[];
}
