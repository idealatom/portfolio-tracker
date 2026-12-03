import type { TokenTransfer } from '../domain/types.ts';
import { evmHistoryNetwork } from '../domain/holding-history.ts';
import { Decimal } from '../domain/decimal.ts';
import { RequestError } from '../shared/operations.ts';
import { fetchJson, jsonObject, SourceError, withBudget } from './http.ts';

const uint = /^(0|[1-9]\d{0,77})$/;
const blockHash = /^0x[\da-f]{64}$/i;
const invalid = () => new SourceError('blockscout_invalid_response');

interface BalanceBlock { at: string; hash?: string; quantity?: string; transfers?: TokenTransfer[] }

/** Blockscout lists confirmed native balances and token transfer blocks; archive balanceOf supplies the actual ERC-20 balance at each block. */
export async function fetchEthereumHoldingHistory(address: string, contract: string | null, transport: typeof fetch, chainId = '1') {
  const network = evmHistoryNetwork(chainId);
  if (!network) throw new RequestError('UNSUPPORTED_HISTORY', 'On-chain history is unavailable for this network.', 422);
  const fetchImpl = withBudget(transport, 40_000);
  const endpoint = new URL(`${network.explorer}/addresses/${address}/${contract ? 'token-transfers' : 'coin-balance-history'}`);
  if (contract) {
    endpoint.searchParams.set('type', 'ERC-20');
    endpoint.searchParams.set('token', contract);
  }
  let url = endpoint;
  const blocks = new Map<string, BalanceBlock>();
  const cursors = new Set<string>();
  const logs = new Map<string, string>();
  for (let page = 0; ; page++) {
    const body = jsonObject(await fetchJson(fetchImpl, url.href, { source: 'blockscout', maxBytes: 1_500_000 }), 'blockscout');
    if (!Array.isArray(body.items) || body.items.length > 50) throw invalid();
    for (const item of body.items) {
      const row = jsonObject(item, 'blockscout');
      const timestamp = contract ? row.timestamp : row.block_timestamp;
      if (typeof timestamp !== 'string' || !timestamp.endsWith('Z') || !Number.isFinite(Date.parse(timestamp)) || Date.parse(timestamp) > Date.now()) throw invalid();
      const at = new Date(timestamp).toISOString();
      let block: BalanceBlock;
      if (contract) {
        const token = jsonObject(row.token, 'blockscout');
        const tokenAddress = token.address_hash ?? token.address;
        const participants = [row.from, row.to].map(side => String(jsonObject(side, 'blockscout').hash).toLowerCase());
        if (typeof tokenAddress !== 'string' || tokenAddress.toLowerCase() !== contract.toLowerCase() || token.type !== 'ERC-20'
          || !participants.includes(address.toLowerCase()) || typeof row.block_hash !== 'string' || !blockHash.test(row.block_hash)) throw invalid();
        block = { at, hash: row.block_hash };
        if (row.transaction_hash !== undefined || row.log_index !== undefined || row.total !== undefined) {
          const total = jsonObject(row.total, 'blockscout');
          if (typeof row.transaction_hash !== 'string' || !blockHash.test(row.transaction_hash)
            || typeof row.log_index !== 'number' || !Number.isSafeInteger(row.log_index) || row.log_index < 0
            || typeof total.value !== 'string' || !uint.test(total.value)
            || !participants.every(hash => /^0x[\da-f]{40}$/.test(hash))) throw invalid();
          const [from, to] = participants;
          const outgoing = from === address.toLowerCase();
          const transfer: TokenTransfer = {
            chainId, contractAddress: contract.toLowerCase(), transactionHash: row.transaction_hash.toLowerCase(), logIndex: row.log_index,
            direction: from === to ? 'self' : outgoing ? 'sent' : 'received', counterparty: outgoing ? to : from,
            quantity: total.value // Convert using decimals at the same block as balanceOf.
          };
          const key = transfer.transactionHash + ':' + transfer.logIndex;
          const fingerprint = JSON.stringify([row.block_hash, at, transfer]);
          if (logs.has(key)) {
            if (logs.get(key) !== fingerprint) throw invalid();
            continue;
          }
          logs.set(key, fingerprint);
          block.transfers = [transfer];
        }
      } else {
        if (typeof row.value !== 'string' || !uint.test(row.value) || !Number.isSafeInteger(row.block_number)) throw invalid();
        block = { at, quantity: new Decimal(row.value).div('1e18').toFixed() };
      }
      const previous = blocks.get(at);
      if (previous && (previous.hash !== block.hash || previous.quantity !== block.quantity)) throw invalid();
      if (previous?.transfers) block.transfers = previous.transfers.concat(block.transfers ?? []);
      blocks.set(at, block);
    }
    if (body.next_page_params === null) break;
    if (page >= 19) throw new RequestError('HISTORY_LIMIT', 'This wallet exceeds the import limit of 1,000 explorer records. You can add dated balances manually.', 422);
    const cursor = jsonObject(body.next_page_params, 'blockscout');
    url = new URL(endpoint);
    // Only the paging fields may change between requests. The address, token, and endpoint stay fixed.
    for (const [key, value] of Object.entries(cursor)) {
      if ((key === 'token' && contract && typeof value === 'string' && value.toLowerCase() === contract.toLowerCase())
        || (key === 'type' && contract && value === 'ERC-20')) continue;
      if (!['block_number', 'index', 'items_count', 'batch_log_index', 'index_in_batch', 'batch_block_hash', 'batch_transaction_hash'].includes(key)
        || value !== null && !((typeof value === 'number' && Number.isSafeInteger(value) && value >= 0)
        || (typeof value === 'string' && (uint.test(value) || blockHash.test(value))))) throw invalid();
      if (value !== null) url.searchParams.set(key, String(value));
    }
    if (!body.items.length || url.href === endpoint.href || cursors.has(url.href)) throw invalid();
    cursors.add(url.href);
  }

  const ordered = [...blocks.values()].sort((a, b) => a.at.localeCompare(b.at));
  if (contract) {
    // A transfer event alone cannot establish the balance of a rebasing or fee-charging token.
    const balanceOf = '0x70a08231' + address.slice(2).toLowerCase().padStart(64, '0');
    // dRPC's public endpoint accepts three calls per JSON-RPC batch. Keep each pair at the same canonical block.
    for (let offset = 0; offset < ordered.length; offset += 3) {
      await Promise.all(ordered.slice(offset, offset + 3).map(async block => {
        const calls = [balanceOf, '0x313ce567'].map((data, id) => ({
          jsonrpc: '2.0', id, method: 'eth_call', params: [{ to: contract, data }, { blockHash: block.hash, requireCanonical: true }]
        }));
        const reply = await fetchJson(fetchImpl, network.archiveRpc, { source: 'blockscout', maxBytes: 4096,
          init: { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(calls) } });
        if (!Array.isArray(reply) || reply.length !== 2) throw invalid();
        const word = (id: number) => {
          const response = reply.find(row => row?.id === id);
          if (response?.error || typeof response?.result !== 'string' || !/^0x[\da-f]{64}$/i.test(response.result)) throw invalid();
          return BigInt(response.result);
        };
        const decimals = word(1);
        if (decimals > 77n) throw invalid();
        const scale = new Decimal(10).pow(Number(decimals));
        block.quantity = new Decimal(word(0).toString()).div(scale).toFixed();
        for (const transfer of block.transfers ?? []) transfer.quantity = new Decimal(transfer.quantity).div(scale).toFixed();
      }));
    }
  }
  return ordered.map(({ at, quantity, transfers }) => ({ at, quantity: quantity!, ...(transfers ? { transfers: transfers.sort((a,b) => a.logIndex - b.logIndex) } : {}) }));
}
