import assert from 'node:assert/strict';
import { keccak_256 } from '@noble/hashes/sha3';
import { newInstrument, newObservation, newPosition } from '../../src/lib/domain/records.ts';
import type { Account, PortfolioData } from '../../src/lib/domain/types.ts';
import { verifyBridgeSettlement } from '../../src/lib/server/bridge-settlement.ts';

export const address = '0x' + '1'.repeat(40);
export const token = '0x' + '2'.repeat(40);
export const tx = '0x' + '3'.repeat(64);
const block = '0x' + '4'.repeat(64);
export const withdrawal = '0x' + '5'.repeat(64);
export const initiationTx = '0x' + 'a'.repeat(64);
export const portal = '0x0bd48f6b86a26d3a217d0fa6ffe2b491b956a7a2';
const bridge = '0x81014f44b0a345033bb2b3b21c7a1a308b35feea';
const topic = (sig: string) => '0x' + Buffer.from(keccak_256(sig)).toString('hex');
export const pad = (hex: string) => hex.replace(/^0x/, '').padStart(64, '0');
export const day = 86_400_000;
const now = Date.now();
const old = new Date(now - 3 * day).toISOString();
export const time = Math.floor((now - day) / 1000);
const blockNumber = '0x100';
export const paid = pad((25220013).toString(16)); // An ERC-20 with 8 decimal places.
const base = { blockHash: block, blockNumber, transactionHash: tx, removed: false };

export function bridgeFixture() {
  const ownerId = crypto.randomUUID();
  const account: Account = { id: crypto.randomUUID(), ownerId, name: 'Sender', source: 'debank', kind: 'evm', address, archived: false,
    totalValueUsd: '135', totalObservedAt: null, observationId: crypto.randomUUID(), stale: true, detailComplete: false, valuationMode: 'detailed', version: 1 };
  const instrument = newInstrument({ id: 'token', name: 'Token', assetType: 'crypto', symbol: 'TOKEN', provider: 'defillama', providerId: 'ethereum:' + token, chainId: '1', contractAddress: token });
  const position = newPosition({ id: crypto.randomUUID(), accountId: account.id, ownerId, name: 'Token claim', source: 'debank', kind: 'defi',
    assetType: 'crypto', chainId: '1', pool: 'Locked', protocol: 'Unichain Bridge', observedAt: old, quantity: '0.2522',
    observationId: account.observationId, valuationMode: 'market', instrumentId: instrument.id, sourceValueUsd: '125' });
  const observation = newObservation({ id: account.observationId!, ownerId, accountId: account.id, source: 'debank', observedAt: old,
    fetchedAt: old, parserVersion: 'debank-dom', totalValueUsd: '135' });
  const state: PortfolioData = { positions: [position], accounts: [account], observations: [observation], instruments: [instrument],
    quotes: [], snapshots: [], settings: { timezone: 'UTC', observationStartedAt: null } };
  const payment = { ...base, address: token, topics: [topic('Transfer(address,address,uint256)'), '0x' + pad(bridge), '0x' + pad(address)], data: '0x' + paid };
  const payout = { ...base, address: bridge, topics: [topic('ERC20BridgeFinalized(address,address,address,address,uint256,bytes)'),
    '0x' + pad(token), '0x' + pad('9'.repeat(40)), '0x' + pad(address)], data: '0x' + pad(address) + paid + pad('60') + pad('0') };
  const exit = { ...base, address: portal, topics: [topic('WithdrawalFinalized(bytes32,bool)'), withdrawal], data: '0x' + pad('1') };
  const receipt = { ...base, status: '0x1', to: portal, logs: [payment, payout, exit] };
  const facts = { failPrimary: false, endpoints: new Set<string>(), canonical: block, network: '0x1', head: '0x120', time, decimals: '0x' + pad('8') };
  const transport: typeof fetch = async (url, init) => {
    facts.endpoints.add(String(url));
    if (String(url) === 'https://eth.drpc.org' && facts.failPrimary) return Response.json({}, { status: 503 });
    const { method, params, id } = JSON.parse(String(init?.body));
    let result;
    if (method === 'eth_chainId') result = facts.network;
    else if (method === 'eth_getTransactionReceipt') { assert.deepEqual(params, [tx]); result = receipt; }
    else if (method === 'eth_getBlockByNumber') {
      if (params[0] === 'finalized') result = { number: facts.head, hash: '0x' + 'a'.repeat(64), timestamp: '0x' + (Math.floor(Date.now() / 1000) - 60).toString(16) };
      else { assert.deepEqual(params, [blockNumber, false]); result = { number: blockNumber, hash: facts.canonical, timestamp: '0x' + facts.time.toString(16) }; }
    } else {
      assert.equal(method, 'eth_call');
      assert.deepEqual(params, [{ to: token, data: '0x313ce567' }, { blockHash: block, requireCanonical: true }]);
      result = facts.decimals;
    }
    return Response.json({ jsonrpc: '2.0', id, result });
  };
  const initiation = { transactionHash: initiationTx, withdrawalHash: withdrawal, timestamp: now - 4 * day,
    rawAmount: BigInt('0x' + paid), remoteToken: '0x' + '9'.repeat(40) };
  return { state, account, position, receipt, payment, payout, exit, facts, transport,
    verify: () => verifyBridgeSettlement(state, position.id, tx, transport, initiation) };
}
