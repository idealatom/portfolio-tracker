import { fetchJson, jsonObject, SourceError } from './http.ts';

const invalid = () => new SourceError('chain_balance_invalid_response');
const hexQuantity = /^0x(?:0|[1-9a-f][\da-f]*)$/i;

export async function evmRequest(transport: typeof fetch, endpoint: string, method: string, params: unknown[]) {
  const reply = jsonObject(await fetchJson(transport, endpoint, { source: 'chain_balance', maxBytes: 1_000_000,
    init: { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) }
  }), 'chain_balance');
  if (reply.id !== 1 || reply.jsonrpc !== '2.0' || reply.error || !('result' in reply)) throw invalid();
  return reply.result;
}

export async function finalizedBlock(transport: typeof fetch, endpoint: string, chainId: string) {
  const [network, result] = await Promise.all([
    evmRequest(transport, endpoint, 'eth_chainId', []), evmRequest(transport, endpoint, 'eth_getBlockByNumber', ['finalized', false])
  ]);
  const block = jsonObject(result, 'chain_balance');
  if (typeof network !== 'string' || !hexQuantity.test(network) || BigInt(network) !== BigInt(chainId)
    || typeof block.hash !== 'string' || !/^0x[\da-f]{64}$/i.test(block.hash)
    || typeof block.number !== 'string' || !hexQuantity.test(block.number)
    || typeof block.timestamp !== 'string' || !hexQuantity.test(block.timestamp)) throw invalid();
  const time = Number(BigInt(block.timestamp)) * 1000;
  const number = Number(BigInt(block.number));
  // A stalled RPC must not present an old block as the wallet's current balance.
  if (!Number.isSafeInteger(number) || !Number.isSafeInteger(time) || time > Date.now() || Date.now() - time > 3_600_000) throw invalid();
  return { blockNumber: number, blockHash: block.hash.toLowerCase(), observedAt: new Date(time).toISOString() };
}
