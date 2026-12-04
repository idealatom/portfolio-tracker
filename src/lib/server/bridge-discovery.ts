import { isUnichainClaim } from '../domain/bridge-settlement.ts';
import type { Account, Observation, PortfolioData, Position } from '../domain/types.ts';
import { applyBridgeSettlement, unichainPortal, verifyBridgeSettlement, withdrawalFinalized } from './bridge-settlement.ts';
import { evmRequest, finalizedBlock } from './evm-rpc.ts';
import { fetchJson, jsonObject, SourceError, withBudget } from './http.ts';
import type { SyncContext } from './types.ts';

const l2Bridge = '0x4200000000000000000000000000000000000010';
const messagePasser = '0x4200000000000000000000000000000000000016';
const l2Messenger = '0x4200000000000000000000000000000000000007';
const l1Messenger = '0x9a3d64e386c18cb1d6d5179a9596a4b5736e98a6';
const initiated = '0x73d170910aba9e6d50b102db522b1dbcd796216f5128b445aa2135272886497e';
const messagePassed = '0x02a52367d10742d8032712c1bb8e0144ff1ec5ffda1ed7d70bb05a2744955054';
const explorer = 'https://unichain.blockscout.com';
const topic = (address: string) => '0x' + address.slice(2).toLowerCase().padStart(64, '0');
const hash = /^0x[\da-f]{64}$/;
const hex = /^0x(?:0|[1-9a-f][\da-f]*)$/;
const invalid = () => new Error('Unverified bridge history');
class MultipleClaims extends Error {}

async function indexedLogs(transport: typeof fetch, base: string, address: string, topics: Record<string, string>) {
  const url = new URL('/api', base);
  // Only a unique lifetime claim is eligible. Two hits already establish ambiguity, so there is no open-ended scan.
  url.search = new URLSearchParams({ module: 'logs', action: 'getLogs', address, fromBlock: '0', toBlock: 'latest', page: '1', offset: '2', ...topics }).toString();
  const body = jsonObject(await fetchJson(transport, url.href, { source: 'blockscout', maxBytes: 300_000 }), 'blockscout');
  if (body.status === '0' && Array.isArray(body.result) && !body.result.length && /no (?:logs|records) found/i.test(String(body.message))) return [];
  if (body.status !== '1' || !Array.isArray(body.result)) throw invalid();
  return body.result.map(row => jsonObject(row, 'blockscout'));
}

const instrumentOf = (state: PortfolioData, position: Position) =>
  state.instruments.find(row => row.id === position.instrumentId) ?? position.privateInstrument;

/** Finds a single canonical exit of this token by this wallet, followed by its exact portal payment. Never writes. */
export async function discoverBridgeSettlement(state: PortfolioData, position: Position, transport: typeof fetch) {
  const account = state.accounts.find(row => row.id === position.accountId);
  const instrument = instrumentOf(state, position);
  if (!account || !instrument || !isUnichainClaim(position, account, instrument)) return null;
  const address = account.address!.toLowerCase();
  const token = instrument.contractAddress!.toLowerCase();
  const getInitiation = async (endpoint: string) => {
    const client = withBudget(transport, 6_000);
    const head = await finalizedBlock(client, endpoint, '130');
    // Read the index barrier before querying its logs, so a lagging index cannot hide a second claim.
    const tip = jsonObject(await fetchJson(client, explorer + '/api/v2/blocks/' + head.blockNumber,
      { source: 'blockscout', maxBytes: 500_000 }), 'blockscout');
    if (tip.height !== head.blockNumber || typeof tip.hash !== 'string' || tip.hash.toLowerCase() !== head.blockHash) throw invalid();
    const exits = await indexedLogs(client, explorer, l2Bridge,
      { topic0: initiated, topic1: topic(token), topic3: topic(address), topic0_1_opr: 'and', topic0_3_opr: 'and', topic1_3_opr: 'and' });
    if (exits.length > 1) throw new MultipleClaims();
    if (!exits.length) return null;
    const [exit] = exits;
    if (exit.address !== l2Bridge || !Array.isArray(exit.topics) || exit.topics.length !== 4 || exit.topics[0] !== initiated
      || exit.topics[1] !== topic(token) || exit.topics[3] !== topic(address) || typeof exit.topics[2] !== 'string' || !/^0x0{24}[\da-f]{40}$/.test(exit.topics[2])
      || typeof exit.transactionHash !== 'string' || !hash.test(exit.transactionHash) || typeof exit.blockNumber !== 'string' || !hex.test(exit.blockNumber)
      || BigInt(exit.blockNumber) > BigInt(head.blockNumber) || typeof exit.data !== 'string' || !/^0x(?:[\da-f]{64}){4,}$/.test(exit.data)
      || exit.data.slice(2, 66) !== topic(address).slice(2)) throw invalid();
    const remoteToken = '0x' + exit.topics[2].slice(-40);
    const [blockResult, receiptResult, recent] = await Promise.all([
      evmRequest(client, endpoint, 'eth_getBlockByNumber', [exit.blockNumber, false]),
      evmRequest(client, endpoint, 'eth_getTransactionReceipt', [exit.transactionHash]),
      // The index has reached finality, but a new claim on the tip could already appear on DeBank.
      evmRequest(client, endpoint, 'eth_getLogs', [{ address: l2Bridge, fromBlock: '0x' + (head.blockNumber + 1).toString(16), toBlock: 'latest',
        topics: [initiated, topic(token), null, topic(address)] }])
    ]);
    if (!Array.isArray(recent)) throw invalid();
    if (recent.length) throw new MultipleClaims();
    const block = jsonObject(blockResult, 'chain_balance');
    const receipt = jsonObject(receiptResult, 'chain_balance');
    if (receipt.status !== '0x1' || receipt.transactionHash !== exit.transactionHash || receipt.blockNumber !== exit.blockNumber
      || block.number !== exit.blockNumber || typeof block.hash !== 'string' || !hash.test(block.hash) || block.hash !== receipt.blockHash ||
      typeof block.timestamp !== 'string' || !hex.test(block.timestamp) || !Array.isArray(receipt.logs)) throw invalid();
    const timestamp = Number(BigInt(block.timestamp)) * 1000;
    if (!Number.isSafeInteger(timestamp) || timestamp > Date.parse(head.observedAt)) throw invalid();
    const logs = receipt.logs.map(row => jsonObject(row, 'chain_balance'));
    if (logs.some(row => row.removed !== false || row.blockHash !== block.hash || row.transactionHash !== exit.transactionHash || !Array.isArray(row.topics))) throw invalid();
    const events = (emitter: string, signature: string) => logs.filter(row => row.address === emitter && Array.isArray(row.topics) && row.topics[0] === signature);
    const withdrawal = events(l2Bridge, initiated);
    const messages = events(messagePasser, messagePassed);
    if (withdrawal.length !== 1 || withdrawal[0].data !== exit.data || JSON.stringify(withdrawal[0].topics) !== JSON.stringify(exit.topics) || messages.length !== 1) throw invalid();
    const message = messages[0];
    if (!Array.isArray(message.topics) || message.topics.length !== 4 || message.topics[2] !== topic(l2Messenger) || message.topics[3] !== topic(l1Messenger)
      || typeof message.data !== 'string' || !/^0x(?:[\da-f]{64}){5,}$/.test(message.data) || BigInt('0x' + message.data.slice(130,194)) !== 128n) throw invalid();
    const withdrawalHash = '0x' + message.data.slice(194,258);
    return { timestamp, transactionHash: exit.transactionHash, withdrawalHash, rawAmount: BigInt('0x' + exit.data.slice(66,130)), remoteToken };
  };
  let initiation;
  const endpoints = ['https://unichain-rpc.publicnode.com', 'https://unichain.drpc.org'];
  for (const [index, endpoint] of endpoints.entries()) {
    try { initiation = await getInitiation(endpoint); break; }
    catch (error) { if (!(error instanceof SourceError) || index === endpoints.length - 1) throw error; }
  }
  if (!initiation) return null;
  const { withdrawalHash } = initiation;
  const payouts = await indexedLogs(transport, 'https://eth.blockscout.com', unichainPortal, { topic0: withdrawalFinalized, topic1: withdrawalHash, topic0_1_opr: 'and' });
  if (payouts.length !== 1) return null;
  return verifyBridgeSettlement(state, position.id, payouts[0].transactionHash, transport, initiation);
}

export async function reconcileBridgeClaims(account: Account, context: SyncContext, fromPage: boolean, listed?: ReadonlySet<string>) {
  const { state, errors } = context;
  const candidates = state.positions.filter(row => row.accountId === account.id && !listed?.has(row.id) && isUnichainClaim(row, account, instrumentOf(state, row)));
  const observations: Observation[] = [];
  const closed = new Set<string>();
  const remaining = Math.max(1, context.deadline - Date.now());
  const transport = withBudget(context.transport, Math.min(remaining, 22_000));
  const startVersion = account.version;
  for (const position of candidates) {
    const carried = state.observations.some(row => row.positionId === position.id && row.bridgeSettlement);
    const version = position.version;
    let proof;
    let multiple = false;
    try { if (!transport.signal.aborted) proof = await discoverBridgeSettlement(state, position, transport); }
    catch (error) { multiple = error instanceof MultipleClaims; }
    if (!proof) {
      // A missing response cannot reverse a settled claim. Distinct new claims can be carried as disputed.
      if (carried && fromPage && !multiple) return { observations: [], closed, discard: true };
      if (fromPage) {
        position.stale = true;
        errors.push({ source: 'debank', accountId: account.id, code: 'bridge_claim_unverified' });
      }
      continue;
    }
    const receipt = applyBridgeSettlement(state, proof, new Date().toISOString());
    closed.add(position.id);
    if (!proof.previousReceipt) observations.push(receipt);
    if (fromPage) position.version = version; // Materializing the source page already advanced this row.
  }
  if (account.version !== startVersion) account.version = startVersion + (fromPage ? 0 : 1);
  return { observations, closed, discard: false };
}
