import type { Account, Instrument, Position, TokenTransfer, TransferNote } from './types.ts';

export interface HoldingHistoryPoint {
  transfers?: TokenTransfer[];
  at: string;
  quantity: string;
  unitPriceUsd: string | null;
  valueUsd: string | null;
  source: 'manual' | 'blockscout' | 'bitcoin';
}

export interface HoldingHistory { points: HoldingHistoryPoint[] }

export function isTransferNote(input: unknown): input is TransferNote {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return false;
  const note = input as Partial<TransferNote>;
  return typeof note.label === 'string' && !!note.label.trim() && note.label.length <= 120
    && Object.keys(note).every(key => ['label','relatedChainId','relatedHash'].includes(key))
    && ((note.relatedHash === undefined && note.relatedChainId === undefined)
      || (!!evmHistoryNetwork(note.relatedChainId) && typeof note.relatedHash === 'string' && /^0x[\da-f]{64}$/i.test(note.relatedHash)));
}

/** Public explorer and archive RPC pairs that serve the same mainnet without an API key. */
const evmHistoryNetworks = new Map([
  ['1', { name: 'Ethereum', explorer: 'https://eth.blockscout.com/api/v2', archiveRpc: 'https://eth.drpc.org' }],
  ['10', { name: 'Optimism', explorer: 'https://explorer.optimism.io/api/v2', archiveRpc: 'https://mainnet.optimism.io' }]
]);

export const evmHistoryNetwork = (chainId: string | null | undefined) => chainId ? evmHistoryNetworks.get(chainId) : undefined;

// Portable restores can remap this instrument’s local ID. Its provider identity survives the restore.
export function isBitcoinHistoryInstrument(instrument?: Instrument | null) {
  return instrument?.assetType === 'crypto' && instrument.provider === 'defillama' && instrument.providerId === 'coingecko:bitcoin'
    && instrument.contractAddress === null && instrument.chainId === null;
}

/** Only direct wallet holdings have an address whose on-chain balance represents the position. */
export function supportsChainHistory(position: Position, account?: Account | null, instrument?: Instrument | null) {
  if (!account || account.id !== position.accountId || position.assetType !== 'crypto' || position.kind !== 'standard'
    || position.direction !== 'asset' || position.protocol || position.pool) return false;
  if (account.kind === 'bitcoin') return account.source === 'bitcoin' && !!account.bitcoinXpub && position.source === 'bitcoin'
    && isBitcoinHistoryInstrument(instrument) && instrument?.id === position.instrumentId;
  return account.kind === 'evm' && /^0x[\da-f]{40}$/i.test(account.address ?? '') && !!instrument && !!evmHistoryNetwork(instrument.chainId)
    && (!position.chainId || position.chainId === instrument.chainId) && (instrument.native ? !instrument.contractAddress : /^0x[\da-f]{40}$/i.test(instrument.contractAddress ?? ''));
}
