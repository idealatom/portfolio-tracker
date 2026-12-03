import type { Account, Instrument, Position } from './types.ts';

export interface HoldingHistoryPoint {
  at: string;
  quantity: string;
  unitPriceUsd: string | null;
  valueUsd: string | null;
  source: 'manual' | 'blockscout' | 'bitcoin';
}

export interface HoldingHistory { points: HoldingHistoryPoint[] }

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
