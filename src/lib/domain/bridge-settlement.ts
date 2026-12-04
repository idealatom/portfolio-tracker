import type { Account, Instrument, Position } from './types.ts';

/** The DeBank component backed by the canonical Unichain ERC-20 exit on Ethereum. */
export function isUnichainClaim(position: Position, account?: Account, instrument?: Instrument) {
  return !!account && !account.archived && account.kind === 'evm' && account.source === 'debank' && account.valuationMode === 'detailed'
    && /^0x[\da-f]{40}$/i.test(account.address ?? '') && position.accountId === account.id && position.source === 'debank'
    && position.kind === 'defi' && position.direction === 'asset' && position.protocol === 'Unichain Bridge' && position.pool === 'Locked'
    && position.chainId === '1' && instrument?.chainId === '1' && /^0x[\da-f]{40}$/i.test(instrument.contractAddress ?? '')
    && !!position.quantity && !position.closed && !!position.observationId && position.observationId === account.observationId;
}
