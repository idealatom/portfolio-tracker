import { Decimal } from '../domain/decimal.ts';
import { evmHistoryNetwork, supportsChainHistory } from '../domain/holding-history.ts';
import { newObservation } from '../domain/records.ts';
import type { Account, Instrument, Observation, Position } from '../domain/types.ts';
import { isDecimal } from '../domain/validation.ts';
import { withBudget } from './http.ts';
import { evmRequest, finalizedBlock } from './evm-rpc.ts';
import type { SyncContext } from './types.ts';

const abiWord = /^0x[\da-f]{64}$/i;
type Candidate = { position: Position; instrument: Instrument; sourceValue: string; sourceQuantity: string | null };

/** Keep direct wallet quantities current when DeBank cannot confirm its total. DeFi claims require their own evidence. */
export async function reconcileWalletZero(account: Account, context: SyncContext): Promise<Observation[]> {
  const { state } = context;
  const reference = account.observationId;
  const original = state.observations.find(row => row.id === reference && row.accountId === account.id && row.source === 'debank' && !row.positionId);
  if (!reference || !original) return [];
  const address = account.address!.toLowerCase();
  const byChain = new Map<string, Candidate[]>();
  for (const position of state.positions) {
    if (position.accountId !== account.id || position.source !== 'debank') continue;
    const latest = state.observations.find(row => row.id === position.observationId && row.positionId === position.id && row.accountId === account.id);
    const proof = latest?.onchainBalance ?? latest?.onchainZero;
    if (proof?.debankObservationId !== reference && (position.closed || position.observationId !== reference)) continue;
    const instrument = position.instrumentId ? state.instruments.find(row => row.id === position.instrumentId) : position.privateInstrument;
    const sourceValue = proof?.previousValueUsd ?? (position.valuationMode === 'manual_total' ? position.manualTotalValue : position.sourceValueUsd);
    if (!instrument?.chainId || instrument.assetType !== 'crypto' || sourceValue == null || position.locked || position.unlockAt
      || !supportsChainHistory(position, account, instrument)) continue;
    const sourceQuantity = proof ? proof.sourceQuantity ?? proof.previousQuantity : position.quantity;
    const rows = byChain.get(instrument.chainId) ?? [];
    rows.push({ position, instrument, sourceValue, sourceQuantity });
    byChain.set(instrument.chainId, rows);
  }

  const remaining = context.deadline - Date.now();
  if (remaining <= 0) return [];
  const transport = withBudget(context.transport, Math.min(15_000, remaining));
  const observations: Observation[] = [];
  await Promise.all([...byChain].map(async ([chainId, rows]) => {
    const endpoint = evmHistoryNetwork(chainId)!.archiveRpc;
    let block;
    try { block = await finalizedBlock(transport, endpoint, chainId); }
    catch { return; }
    const at = { blockHash: block.blockHash, requireCanonical: true };
    const balanceOf = '0x70a08231' + address.slice(2).padStart(64, '0');
    for (const { position, instrument, sourceValue, sourceQuantity } of rows) {
      if (transport.signal.aborted) break;
      if (Date.parse(block.observedAt) <= Date.parse(position.observedAt)
        || (account.totalObservedAt && Date.parse(block.observedAt) <= Date.parse(account.totalObservedAt))) continue;
      const contractAddress = instrument.contractAddress?.toLowerCase() ?? null;
      let raw: bigint;
      let decimals = 18;
      try {
        const balance = contractAddress
          ? await evmRequest(transport, endpoint, 'eth_call', [{ to: contractAddress, data: balanceOf }, at])
          : await evmRequest(transport, endpoint, 'eth_getBalance', [address, at]);
        if (typeof balance !== 'string' || !(contractAddress ? abiWord : /^0x(?:0|[1-9a-f][\da-f]{0,63})$/i).test(balance)) continue;
        raw = BigInt(balance);
        if (raw && contractAddress) {
          const scale = await evmRequest(transport, endpoint, 'eth_call', [{ to: contractAddress, data: '0x313ce567' }, at]);
          if (typeof scale !== 'string' || !abiWord.test(scale) || BigInt(scale) > 77n) continue;
          decimals = Number(BigInt(scale));
        }
      } catch { continue; }
      const quantity = new Decimal(raw.toString()).div(new Decimal(10).pow(decimals));
      // A wallet-wide positive balance cannot be assigned to two positions. Only update valued, individually identified holdings.
      if (raw && (account.valuationMode !== 'detailed' || !sourceQuantity || !new Decimal(sourceQuantity).gt(0)
        || rows.filter(row => (row.instrument.contractAddress?.toLowerCase() ?? null) === contractAddress).length !== 1)) continue;
      if (!raw && position.closed) continue;
      const unchanged = position.quantity !== null && quantity.eq(position.quantity);
      if (unchanged && position.observationId !== reference && Date.parse(block.observedAt) - Date.parse(position.observedAt) < 86_400_000) continue;
      const fallbackUsd = raw ? quantity.times(sourceValue).div(sourceQuantity!).toFixed() : '0';
      if (!isDecimal(fallbackUsd)) continue;
      const proof = { chainId, address, contractAddress, blockNumber: block.blockNumber, blockHash: block.blockHash,
        previousQuantity: position.quantity, sourceQuantity, previousValueUsd: sourceValue, debankObservationId: reference };
      const observation = newObservation({ id: crypto.randomUUID(), ownerId: account.ownerId, accountId: account.id, positionId: position.id,
        source: 'debank', observedAt: block.observedAt, fetchedAt: new Date().toISOString(), parserVersion: 'evm-finalized-balance-v1',
        totalValueUsd: raw ? null : '0', ...(raw ? { onchainBalance: { ...proof, quantity: quantity.toFixed() } } : { onchainZero: proof, precision: 'exact' }) });
      if (raw && !position.priceObservedAt) position.priceObservedAt = account.totalObservedAt ?? original.observedAt;
      position.observationId = observation.id;
      position.observedAt = observation.observedAt;
      position.closed = !raw;
      position.stale = false;
      position.quantity = quantity.toFixed();
      if (position.valuationMode === 'manual_total') position.manualTotalValue = fallbackUsd;
      else position.sourceValueUsd = fallbackUsd;
      position.version++;
      observations.push(observation);
    }
  }));
  state.observations.push(...observations);
  return observations;
}
