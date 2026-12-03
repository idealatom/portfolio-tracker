import { isUnichainClaim } from '../domain/bridge-settlement.ts';
import { Decimal } from '../domain/decimal.ts';
import { evmHistoryNetwork } from '../domain/holding-history.ts';
import { newObservation } from '../domain/records.ts';
import type { Account, Observation, PortfolioData, Position } from '../domain/types.ts';
import { RequestError } from '../shared/operations.ts';
import { evmRequest, finalizedBlock } from './evm-rpc.ts';
import { jsonObject, SourceError, withBudget } from './http.ts';

// Mainnet deployment addresses from ethereum-optimism/superchain-registry, superchain/configs/mainnet/unichain.toml.
const bridge = '0x81014f44b0a345033bb2b3b21c7a1a308b35feea';
export const unichainPortal = '0x0bd48f6b86a26d3a217d0fa6ffe2b491b956a7a2';
const transfer = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';
const bridgeFinalized = '0xd59c65b35445225835c83f50b6ede06a7be047d22e357073e250d9af537518cd';
export const withdrawalFinalized = '0xdb5c7652857aa163daadd670e116628fb42e869d8ac4251ef8971d9e5727df1b';
const hash = /^0x[\da-f]{64}$/i;
const quantityHex = /^0x(?:0|[1-9a-f][\da-f]*)$/i;
const word = (address: string) => address.slice(2).padStart(64, '0');
const rejected = (message: string) => new RequestError('UNVERIFIED_BRIDGE_SETTLEMENT', message, 422);
const previousValue = (position: Position) => position.valuationMode === 'manual_total' ? position.manualTotalValue : position.sourceValueUsd;

/** A single canonical exit found across the wallet's full indexed history of this token at the Unichain bridge. */
export interface UniqueBridgeInitiation {
  transactionHash: string;
  withdrawalHash: string;
  rawAmount: bigint;
  remoteToken: string;
  timestamp: number;
}

export interface VerifiedSettlement {
  previousReceipt?: Observation;
  evidence: NonNullable<Observation['bridgeSettlement']>;
  observedAt: string;
  position: Position;
  account: Account;
}

function checkUnused(state: PortfolioData, transactionHash: string, withdrawalHash?: string) {
  if (state.observations.some(row => row.bridgeSettlement && (row.bridgeSettlement.transactionHash === transactionHash ||
    row.bridgeSettlement.withdrawalHash === withdrawalHash))) throw rejected('This bridge withdrawal has already been reconciled.');
}

export async function verifyBridgeSettlement(state: PortfolioData, positionId: unknown, txHash: unknown, transport: typeof fetch, initiation?: UniqueBridgeInitiation): Promise<VerifiedSettlement> {
  if (typeof txHash !== 'string' || !hash.test(txHash)) throw rejected('Enter the Ethereum finalization transaction hash.');
  const transactionHash = txHash.toLowerCase();
  if (!initiation) checkUnused(state, transactionHash);
  const position = state.positions.find(row => row.id === positionId);
  const account = state.accounts.find(row => row.id === position?.accountId);
  const instrument = state.instruments.find(row => row.id === position?.instrumentId) ?? position?.privateInstrument;
  const original = state.observations.find(row => row.id === account?.observationId);
  if (!position || !account || !instrument || !isUnichainClaim(position, account, instrument) || account.totalValueUsd === null
    || !original || original.ownerId !== account.ownerId || original.accountId !== account.id || original.positionId !== null || original.source !== 'debank') {
    throw rejected('Choose an open Unichain Bridge position from the current DeBank observation.');
  }
  const sourceValue = previousValue(position);
  if (sourceValue == null || !new Decimal(sourceValue).gt(0) || !new Decimal(position.quantity!).gt(0)) throw rejected('The original position has no positive amount or source value.');
  const contractAddress = instrument.contractAddress!.toLowerCase();
  if (state.positions.some(other => {
    const asset = state.instruments.find(row => row.id === other.instrumentId) ?? other.privateInstrument;
    return other.id !== position.id && asset?.contractAddress?.toLowerCase() === contractAddress && isUnichainClaim(other, account, asset);
  })) throw rejected('There are multiple open claims for the same token on this bridge.');
  const address = account.address!.toLowerCase();
  // A preview and its later commit each verify from scratch. If one RPC is unavailable, the second verifies the entire proof independently.
  const readProof = async (endpoint: string): Promise<VerifiedSettlement> => {
    const client = withBudget(transport, 10_000);
    const [finalized, receiptResult] = await Promise.all([finalizedBlock(client, endpoint, '1'),
      evmRequest(client, endpoint, 'eth_getTransactionReceipt', [transactionHash])]);
    if (receiptResult === null) throw rejected('No mined Ethereum receipt was found for this transaction.');
    const receipt = jsonObject(receiptResult, 'chain_balance');
    if (receipt.transactionHash !== transactionHash || receipt.status !== '0x1' || receipt.to !== unichainPortal || !Array.isArray(receipt.logs)
      || typeof receipt.blockHash !== 'string' || !hash.test(receipt.blockHash) || typeof receipt.blockNumber !== 'string' || !quantityHex.test(receipt.blockNumber)
      || BigInt(receipt.blockNumber) > BigInt(finalized.blockNumber)) throw rejected('The transaction is not a finalized, successful call to the Unichain portal.');
    const block = jsonObject(await evmRequest(client, endpoint, 'eth_getBlockByNumber', [receipt.blockNumber, false]), 'chain_balance');
    if (block.hash !== receipt.blockHash || block.number !== receipt.blockNumber || typeof block.timestamp !== 'string' || !quantityHex.test(block.timestamp))
      throw rejected('The receipt does not belong to the canonical Ethereum block.');
    const timestamp = Number(BigInt(block.timestamp)) * 1000;
    const positionTime = Date.parse(position.observedAt);
    const referenceTime = Date.parse(original.observedAt);
    if (!Number.isSafeInteger(timestamp) || timestamp > Date.parse(finalized.observedAt)
      || (initiation ? initiation.timestamp > Math.min(positionTime, referenceTime) || timestamp <= initiation.timestamp
        : timestamp <= Math.max(positionTime, referenceTime))) throw rejected('The payout must follow the original DeBank balance.');
    const logs = receipt.logs.map(raw => {
      const log = jsonObject(raw, 'chain_balance');
      if (log.removed !== false || log.blockHash !== receipt.blockHash || log.blockNumber !== receipt.blockNumber || log.transactionHash !== transactionHash
        || typeof log.address !== 'string' || !Array.isArray(log.topics) || typeof log.data !== 'string') throw rejected('The transaction logs could not be verified.');
      return { address: log.address.toLowerCase(), topics: log.topics as unknown[], data: log.data };
    });
    const event = (emitter: string, signature: string) => {
      const matching = logs.filter(log => log.address === emitter && log.topics[0] === signature);
      if (matching.length !== 1) throw rejected('The receipt must contain one unambiguous portal withdrawal, bridge payout and token transfer.');
      return matching[0];
    };
    const exit = event(unichainPortal, withdrawalFinalized);
    const payout = event(bridge, bridgeFinalized);
    const payment = event(contractAddress, transfer);
    const withdrawalHash = exit.topics[1];
    if (exit.topics.length !== 2 || typeof withdrawalHash !== 'string' || !hash.test(withdrawalHash) || exit.data !== '0x' + '1'.padStart(64, '0'))
      throw rejected('The portal did not confirm a successful withdrawal.');
    if (initiation && initiation.withdrawalHash !== withdrawalHash) throw rejected('The L1 withdrawal hash does not match the Unichain message.');
    const previousReceipt = initiation && state.observations.find(row => row.positionId === position.id && row.accountId === account.id &&
      row.bridgeSettlement?.transactionHash === transactionHash && row.bridgeSettlement.withdrawalHash === withdrawalHash);
    if (!previousReceipt) checkUnused(state, transactionHash, withdrawalHash);
    if (payout.topics.length !== 4 || payout.topics[1] !== '0x' + word(contractAddress) ||
      typeof payout.topics[2] !== 'string' || !/^0x0{24}[\da-f]{40}$/.test(payout.topics[2]) || payout.topics[3] !== '0x' + word(address)
      || !/^0x(?:[\da-f]{64}){4,}$/.test(payout.data) || payout.data.slice(2, 66) !== word(address)
      || payment.topics.length !== 3 || payment.topics[1] !== '0x' + word(bridge) || payment.topics[2] !== '0x' + word(address)
      || !hash.test(payment.data) || payment.data.slice(2) !== payout.data.slice(66, 130)) throw rejected('The token, payer, recipient or amount does not match this bridge claim.');
    if (initiation && (initiation.rawAmount !== BigInt(payment.data) || payout.topics[2] !== '0x' + word(initiation.remoteToken))) {
      throw rejected('The L2 and L1 bridge payments differ.');
    }
    const extraBytes = BigInt('0x' + payout.data.slice(194, 258));
    if (payout.data.slice(130, 194) !== '60'.padStart(64, '0') || (extraBytes + 31n) / 32n !== BigInt((payout.data.length - 258) / 64)) {
      throw rejected('The bridge payout event could not be decoded.');
    }
    const decimals = await evmRequest(client, endpoint, 'eth_call', [{ to: contractAddress, data: '0x313ce567' }, { blockHash: receipt.blockHash, requireCanonical: true }]);
    if (typeof decimals !== 'string' || !hash.test(decimals) || BigInt(decimals) > 77n) throw rejected('The token decimals could not be verified at the payout block.');
    const paid = new Decimal(BigInt(payment.data).toString()).div(new Decimal(10).pow(Number(BigInt(decimals))));
    const expected = new Decimal(position.quantity!);
    if (!paid.toDecimalPlaces(expected.decimalPlaces()).eq(expected) || paid.minus(expected).abs().gt(expected.times('0.0001'))) {
      throw rejected('The finalized payout does not match the full amount of the recorded position.');
    }
    return { previousReceipt, position: { ...position }, account: { ...account }, observedAt: new Date(timestamp).toISOString(), evidence: { transactionHash, withdrawalHash, blockNumber: Number(BigInt(receipt.blockNumber)),
      ...(initiation && { initiationTransactionHash: initiation.transactionHash }), blockHash: receipt.blockHash, address, contractAddress, paidQuantity: paid.toFixed(), previousQuantity: position.quantity!,
      previousValueUsd: sourceValue, debankObservationId: original.id } };
  };
  for (const endpoint of [evmHistoryNetwork('1')!.archiveRpc, 'https://ethereum-rpc.publicnode.com']) {
    try { return await readProof(endpoint); }
    catch (error) { if (!(error instanceof SourceError)) throw error; }
  }
  throw new RequestError('BRIDGE_SOURCE_UNAVAILABLE', 'Ethereum could not verify the receipt. The portfolio has been kept as it was.', 502);
}

export function applyBridgeSettlement(state: PortfolioData, verified: VerifiedSettlement, now: string): Observation {
  const { evidence } = verified;
  if (!verified.previousReceipt) checkUnused(state, evidence.transactionHash, evidence.withdrawalHash);
  const position = state.positions.find(row => row.id === verified.position.id);
  const account = state.accounts.find(row => row.id === verified.account.id);
  if (!position || !account || position.closed || position.version !== verified.position.version || account.version !== verified.account.version ||
    account.totalValueUsd === null || position.observationId !== evidence.debankObservationId || account.observationId !== evidence.debankObservationId ||
    position.quantity !== evidence.previousQuantity || previousValue(position) !== evidence.previousValueUsd) throw new RequestError('VERSION_CONFLICT', 'The bridge position changed. Reload before reconciling it.', 409);
  const observation = verified.previousReceipt ?? newObservation({ id: crypto.randomUUID(), ownerId: account.ownerId, accountId: account.id, positionId: position.id,
    observedAt: verified.observedAt, fetchedAt: now, source: 'debank', totalValueUsd: '0', precision: 'exact',
    parserVersion: 'unichain-withdrawal-v1', bridgeSettlement: evidence });
  if (!verified.previousReceipt) state.observations.push(observation);
  Object.assign(position, { closed: true, stale: false, quantity: '0', observedAt: verified.observedAt, observationId: observation.id, version: position.version + 1 });
  if (position.valuationMode === 'manual_total') position.manualTotalValue = '0';
  else position.sourceValueUsd = '0';
  // Retire precisely the paid component of the old reference. The original DeBank observation is immutable.
  account.totalValueUsd = new Decimal(account.totalValueUsd).minus(evidence.previousValueUsd).toFixed();
  account.version++;
  return observation;
}
