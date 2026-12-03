import { bytesToHex } from '@noble/hashes/utils';
import { keccak_256 } from '@noble/hashes/sha3';
import { Decimal } from '../domain/decimal.ts';
import { normalizeAddress } from '../domain/validation.ts';
import { fetchJson, jsonObject, SourceError, withBudget } from './http.ts';

// Official mainnet/10 deployment addresses in etherfi-protocol/cash-v3.
const safeFactory = '0xF4e147Db314947fC1275a8CbB6Cde48c510cd8CF';
const cashLens = '0x7DA874f3BacA1A8F0af27E5ceE1b8C66A772F84E';
const selector = (signature: string) => bytesToHex(keccak_256(new TextEncoder().encode(signature))).slice(0, 8);
const uintWord = (value: number) => value.toString(16).padStart(64, '0');

export type EtherFiCashConfig = { rpcUrl: string; vaults: ReadonlySet<string> };

export function etherFiCashFromEnv(env: Record<string, string | undefined>): EtherFiCashConfig | undefined {
  const input = env.ETHERFI_CASH_VAULTS?.trim();
  if (!input) return undefined;
  let vaults: string[];
  try { vaults = input.split(',').map(address => normalizeAddress(address.trim())); }
  catch { throw new Error('Set ETHERFI_CASH_VAULTS to comma-separated EVM vault addresses.'); }
  let rpc: URL;
  try { rpc = new URL(env.OPTIMISM_RPC_URL ?? ''); }
  catch { throw new Error('Set OPTIMISM_RPC_URL for the ether.fi Cash vaults.'); }
  if (!['http:', 'https:'].includes(rpc.protocol) || rpc.username || rpc.password || rpc.hash) {
    throw new Error('OPTIMISM_RPC_URL must be an HTTP(S) URL without user info or a fragment.');
  }
  return { rpcUrl: rpc.href, vaults: new Set(vaults) };
}

function invalidResponse(): never {
  throw new SourceError('etherfi_invalid_response');
}

/** SafeCashData is an ABI tuple. CashLens.totalBorrow uses six decimal USD units for both lending engines. */
function totalDebt(result: string): string {
  const words = result.slice(2).match(/.{64}/g) ?? [];
  const word = (index: number) => {
    if (!words[index]) return invalidResponse();
    return BigInt(`0x${words[index]}`);
  };
  const isPointer = (offset: bigint) =>
    offset >= 13n * 32n && offset % 32n === 0n && offset / 32n + 1n < BigInt(words.length);

  // The single return tuple starts after the top-level offset and has thirteen head words.
  if (word(0) !== 32n || word(1) > 1n || ![2, 3, 4, 5, 13].every(index => isPointer(word(index)))) return invalidResponse();
  const borrows = Number(word(3) / 32n) + 1;
  const count = word(borrows);
  if (count * 2n > BigInt(words.length - borrows - 1)) return invalidResponse();
  const amount = word(7);
  if (amount > 0n && (count === 0n || !Array.from({ length: Number(count) }, (_, i) => word(borrows + 2 + i * 2)).some(value => value > 0n))) return invalidResponse();
  return new Decimal(amount.toString()).div(1_000_000).toFixed();
}

export async function fetchEtherFiCashDebt(config: EtherFiCashConfig, address: string, transport: typeof fetch, timeoutMs: number): Promise<string> {
  const vault = normalizeAddress(address);
  if (!config.vaults.has(vault)) throw new SourceError('etherfi_not_a_safe');
  const fetch = withBudget(transport, Math.min(8_000, timeoutMs));
  let id = 0;
  async function rpc(method: string, params: unknown[]) {
    const requestId = ++id;
    const response = jsonObject(await fetchJson(fetch, config.rpcUrl, {
      source: 'etherfi', maxBytes: 131_072,
      init: { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: requestId, method, params }) }
    }), 'etherfi');
    if (response.id !== requestId || response.jsonrpc !== '2.0' || 'error' in response
      || typeof response.result !== 'string' || !/^0x[0-9a-f]+$/i.test(response.result)) return invalidResponse();
    return response.result;
  }
  const [chain, block] = await Promise.all([rpc('eth_chainId', []), rpc('eth_blockNumber', [])]);
  if (BigInt(chain) !== 10n) throw new SourceError('etherfi_wrong_chain');
  const addressWord = vault.slice(2).padStart(64, '0');
  const call = async (to: string, signature: string, args: string) => {
    const encoded = await rpc('eth_call', [{ to, data: `0x${selector(signature)}${args}` }, block]);
    if ((encoded.length - 2) % 64 !== 0) return invalidResponse();
    return encoded;
  };

  const registered = await call(safeFactory, 'isEtherFiSafe(address)', addressWord);
  if (registered !== `0x${uintWord(1)}`) {
    if (registered === `0x${uintWord(0)}`) throw new SourceError('etherfi_not_a_safe');
    return invalidResponse();
  }
  const cash = await call(cashLens, 'getSafeCashData(address,address[])', addressWord + uintWord(64) + uintWord(0));
  return totalDebt(cash);
}
