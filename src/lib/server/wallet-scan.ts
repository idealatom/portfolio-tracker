import type { Account } from '../domain/types.ts';
import { asOf, DAY, type BalanceSeries, type Sample, type ScanResult } from '../domain/backfill.ts';
import { Decimal } from '../domain/decimal.ts';
import { fetchBitcoinHoldingHistory } from './bitcoin-history.ts';
import { cryptoInstrument } from './prices.ts';
import { fetchJson, jsonObject, SourceError, withBudget } from './http.ts';

export interface ScanInput {
  account: Pick<Account, 'id' | 'address' | 'bitcoinXpub' | 'bitcoinScanMode'>;
  tokens: { chain: string; token: string | null; symbol: string; direct: boolean }[] | null;
  until: number;
  start?: number;
}
const sources: Record<string, [string, string, string?]> = {
  '1': ['ETH', 'eth.drpc.org', 'eth.blockscout.com'],
  '10': ['ETH', 'mainnet.optimism.io', 'explorer.optimism.io'],
  '8453': ['ETH', 'base.drpc.org', 'base.blockscout.com'],
  '42161': ['ETH', 'arbitrum.drpc.org', 'arbitrum.blockscout.com'],
  '137': ['POL', 'polygon.drpc.org', 'polygon.blockscout.com'],
  '56': ['BNB', 'bsc.drpc.org'],
  '43114': ['AVAX', 'avalanche.drpc.org'],
  '100': ['XDAI', 'gnosis.drpc.org'],
  '534352': ['ETH', 'scroll.drpc.org']
};
const address = /^0x[0-9a-f]{40}$/;
const hex = /^0x[0-9a-f]{1,64}$/i;
const invalid = () => new SourceError('history_invalid_response');
const safeName = (name: string) => (/^[\p{L}\p{N}.$_+ -]{1,48}$/u.test(name) ? name : 'ERC-20');
const receipt =
  /^(?:aEth|aBas|aOpt|aArb|aPol|variableDebt|stableDebt|Uni-V|sushi-lp|curve-|stkAAVE|cUSDC|cDAI)|(?:\bLP|Vault|Pool|Debt|Liquidity|Receipt)\b/i;
const epoch = (v: string) => Math.floor(Date.parse(v) / 1000);
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function rpc(transport: typeof fetch, host: string, method: string, params: unknown[]) {
  const data = jsonObject(
    await fetchJson(transport, 'https://' + host, {
      source: 'archive',
      maxBytes: 2_000_000,
      timeoutMs: 8000,
      init: {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params })
      }
    }),
    'archive'
  );
  if (data.error || data.id !== 1 || data.result == null) throw invalid();
  return data.result;
}

async function balance(transport: typeof fetch, host: string, wallet: string, token: string, block: string) {
  const read = async (data: string) => {
    const word = await rpc(transport, host, 'eth_call', [{ to: token, data }, block]);
    if (typeof word !== 'string' || !/^0x[0-9a-f]{64}$/i.test(word)) throw invalid();
    return BigInt(word);
  };
  if (token === 'native') {
    const raw = await rpc(transport, host, 'eth_getBalance', [wallet, block]);
    if (typeof raw !== 'string' || !hex.test(raw)) throw invalid();
    return new Decimal(BigInt(raw).toString()).div('1e18').toFixed();
  }
  const raw = await read('0x70a08231' + wallet.slice(2).padStart(64, '0'));
  if (raw === 0n) return '0';
  const scale = await read('0x313ce567');
  if (scale > 77n) throw invalid();
  return new Decimal(raw.toString()).div(new Decimal(10).pow(Number(scale))).toFixed();
}

type Block = { at: number; number: number; hash?: string; quantity?: string };
interface Token {
  symbol: string;
  blocks: Map<number, Block>;
  known: boolean;
}
async function discover(
  transport: typeof fetch,
  explorer: string,
  wallet: string,
  native: boolean,
  until: number,
  start: number,
  tokens: Map<string, Token>,
  gaps: Set<string>
) {
  const endpoint =
    'https://' + explorer + '/api/v2/addresses/' + wallet + (native ? '/coin-balance-history' : '/token-transfers?type=ERC-20');
  let url = new URL(endpoint);
  const seen = new Set<string>();
  let last = Infinity;
  for (let page = 0; page < 100; page++) {
    const body = jsonObject(
      await fetchJson(transport, url.href, { source: 'explorer', maxBytes: 2_000_000, timeoutMs: 10_000 }),
      'explorer'
    );
    if (!Array.isArray(body.items) || body.items.length > 50) throw invalid();
    let before = false;
    for (const row of body.items) {
      const at = epoch(native ? row.block_timestamp : row.timestamp);
      const number = row.block_number;
      if (!Number.isSafeInteger(at) || at <= 0 || !Number.isSafeInteger(number) || number < 0 || number > last) throw invalid();
      last = number;
      if (at >= until) continue;
      if (native) {
        if (typeof row.value !== 'string' || !/^\d{1,78}$/.test(row.value)) throw invalid();
        tokens.get('native')!.blocks.set(number, { at, number, quantity: new Decimal(row.value).div('1e18').toFixed() });
        if (at <= start) before = true;
      } else {
        const contract = String(row.token?.address_hash ?? row.token?.address).toLowerCase();
        if (
          !address.test(contract) ||
          row.token.type !== 'ERC-20' ||
          ![row.from?.hash, row.to?.hash].some((x) => String(x).toLowerCase() === wallet) ||
          !/^0x[0-9a-f]{64}$/i.test(row.block_hash)
        )
          throw invalid();
        if (row.total?.value === '0') continue;
        if (!tokens.has(contract)) {
          const symbol = safeName(String(row.token.symbol || 'ERC-20'));
          if (receipt.test(symbol) || !(Number(row.token.exchange_rate) > 0) || tokens.size >= 80) {
            gaps.add('Unverified or protocol tokens skipped');
            continue;
          }
          tokens.set(contract, { symbol, known: false, blocks: new Map() });
        }
        const group = tokens.get(contract)!;
        if (at < start && [...group.blocks.values()].some((b) => b.at <= start)) continue;
        group.blocks.set(number, { at, number, hash: row.block_hash.toLowerCase() });
      }
    }
    if (body.next_page_params === null || before) return;
    if (!body.items.length) throw invalid();
    url = new URL(endpoint);
    for (const [key, value] of Object.entries(jsonObject(body.next_page_params, 'explorer'))) {
      if (value === null || (key === 'type' && value === 'ERC-20')) continue;
      if (
        ![
          'block_number',
          'index',
          'items_count',
          'batch_log_index',
          'index_in_batch',
          'batch_block_hash',
          'batch_transaction_hash'
        ].includes(key) ||
        !/^(?:\d{1,78}|0x[a-f0-9]{64})$/i.test(String(value))
      )
        throw invalid();
      url.searchParams.set(key, String(value));
    }
    if (seen.has(url.href) || url.href === endpoint) throw invalid();
    seen.add(url.href);
  }
  gaps.add('Explorer page limit reached');
}

const blocksByDay = new Map<string, number>();
async function archiveBlock(transport: typeof fetch, chain: string, host: string, at: number) {
  const key = String(chain) + ':' + at;
  if (blocksByDay.has(key)) return blocksByDay.get(key)!;
  const slug: Record<string, string> = {
    '1': 'ethereum',
    '10': 'optimism',
    '42161': 'arbitrum',
    '8453': 'base',
    '56': 'bsc',
    '137': 'polygon',
    '100': 'xdai',
    '43114': 'avax',
    '534352': 'scroll'
  };
  const block = jsonObject(
    await fetchJson(transport, 'https://coins.llama.fi/block/' + slug[chain] + '/' + at, {
      source: 'blocks',
      maxBytes: 2048,
      timeoutMs: 6000
    }),
    'blocks'
  );
  if (typeof block.height !== 'number' || !Number.isSafeInteger(block.height) || block.height <= 0) throw invalid();
  const raw = jsonObject(
    await rpc(transport, host, 'eth_getBlockByNumber', ['0x' + block.height.toString(16), false]),
    'archive'
  );
  if (
    typeof raw.timestamp !== 'string' ||
    !hex.test(raw.timestamp) ||
    Number(raw.timestamp) > at ||
    at - Number(raw.timestamp) > 600
  )
    throw invalid();
  if (blocksByDay.size > 5000) blocksByDay.clear();
  blocksByDay.set(key, block.height);
  return block.height;
}

export function trimEvents(events: Sample[], start: number, until: number): Sample[] {
  const rows = new Map(events.filter(([t]) => t < until));
  const sorted = [...rows].sort(([a], [b]) => a - b);
  const initial = asOf(sorted, start);
  return [...(initial ? [[start, initial[1]] as Sample] : []), ...sorted.filter(([t]) => t > start)];
}

export async function scanBalances(
  input: ScanInput,
  chain: string,
  fetchImpl: typeof fetch,
  esplora?: string
): Promise<ScanResult> {
  const { account, until, start = 0 } = input;
  const series: BalanceSeries[] = [];
  const gaps = new Set<string>();
  const push = (token: string, symbol: string, source: BalanceSeries['source'], events: Sample[], sampled = false) => {
    const trimmed = trimEvents(sampled ? events.filter(([time]) => time >= start) : events, start, until);
    if (trimmed.some(([, q]) => new Decimal(q).gt(0)))
      series.push({
        accountId: account.id,
        chain,
        token,
        symbol: safeName(symbol),
        events: trimmed,
        source,
        until,
        prices: [],
        sampled
      });
  };
  if (chain === 'btc') {
    let next = 0;
    const paced: typeof fetch = async (url, init) => {
      const now = Date.now(),
        at = Math.max(next, now);
      next = at + 220;
      await pause(at - now);
      return fetchImpl(url, init);
    };
    const rows = await fetchBitcoinHoldingHistory(account, paced, esplora, 180_000);
    push(
      'native',
      'BTC',
      'Esplora',
      rows.map((p) => [epoch(p.at), p.quantity])
    );
    return { series, gaps: [] };
  }
  const wallet = account.address?.toLowerCase();
  if (!wallet || !address.test(wallet) || !sources[chain]) throw invalid();
  const [native, host, explorer] = sources[chain];
  const transport = withBudget(fetchImpl, 100_000);
  const tokens = new Map<string, Token>();
  const known = (input.tokens ?? []).filter((t) => t.chain === chain && t.direct);
  const protocols = new Set(input.tokens?.filter((t) => t.chain === chain && !t.direct).map((t) => t.token?.toLowerCase()));
  tokens.set('native', { symbol: native, known: true, blocks: new Map() });
  for (const row of known) {
    const id = row.token?.toLowerCase();
    if (id && address.test(id) && !receipt.test(row.symbol))
      tokens.set(id, { symbol: safeName(row.symbol), known: true, blocks: new Map() });
    else if (!id || receipt.test(row.symbol)) gaps.add('Unidentified or protocol tokens skipped');
  }
  if (explorer) {
    for (const coin of [true, false]) {
      try {
        await discover(transport, explorer, wallet, coin, until, start, tokens, gaps);
      } catch {
        gaps.add(coin ? 'Native history incomplete' : 'Token discovery incomplete');
      }
    }
  } else gaps.add('No transfer index');
  for (const [id, token] of tokens) {
    if (!token.known && protocols.has(id)) {
      tokens.delete(id);
      gaps.add('Protocol tokens skipped');
    }
  }
  const balances = tokens.get('native')!.blocks;
  if (balances.size)
    push(
      'native',
      native,
      'Blockscout',
      [...balances.values()].map((b) => [b.at, b.quantity!])
    );
  const check = [...tokens].filter(([id, t]) => id !== 'native' && t.blocks.size);
  const sparse = [...tokens].filter(([, t]) => t.known && !t.blocks.size && known.length && gaps.size);
  if (check.length || sparse.length) {
    try {
      const network = await rpc(transport, host, 'eth_chainId', []);
      if (typeof network !== 'string' || !hex.test(network) || BigInt(network) !== BigInt(chain)) throw invalid();
      // Prefer a block-hash pinned read. Avoid downloading an entire block per transfer.
      let failures = 0;
      for (const [id, token] of check) {
        const events: Sample[] = [];
        const list = [...token.blocks.values()].sort((a, b) => b.number - a.number);
        for (const b of list) {
          if (transport.signal.aborted || failures >= 4) break;
          try {
            const data = ['0x70a08231' + wallet.slice(2).padStart(64, '0'), '0x313ce567'];
            const calls = data.map((selector, index) => ({
              jsonrpc: '2.0',
              id: index,
              method: 'eth_call',
              params: [
                { to: id, data: selector },
                { blockHash: b.hash, requireCanonical: true }
              ]
            }));
            const result = await fetchJson(transport, 'https://' + host, {
              source: 'archive',
              maxBytes: 8192,
              timeoutMs: 10000,
              init: { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(calls) }
            });
            if (!Array.isArray(result) || result.length !== 2 || result.some((r) => r?.error)) {
              // Some archive nodes only accept block numbers. Check the canonical hash before using one.
              const height = '0x' + b.number.toString(16);
              const header = jsonObject(await rpc(transport, host, 'eth_getBlockByNumber', [height, false]), 'archive');
              if (header.hash !== b.hash || Number(header.timestamp) !== b.at) throw invalid();
              events.push([b.at, await balance(transport, host, wallet, id, height)]);
              failures = 0;
              await pause(350);
              continue;
            }
            const word = (index: number) => {
              const row = result.find((r) => r?.id === index);
              if (row?.error || !/^0x[0-9a-f]{64}$/i.test(row?.result)) throw invalid();
              return BigInt(row.result);
            };
            const decimals = word(1);
            if (decimals > 77n) throw invalid();
            events.push([b.at, new Decimal(word(0).toString()).div(new Decimal(10).pow(Number(decimals))).toFixed()]);
            failures = 0;
          } catch (cause) {
            failures++;
            if (cause instanceof SourceError && cause.code.endsWith('rate_limited')) {
              gaps.add('Archive rate limited');
              failures = 4;
            }
            break;
          }
          await pause(350);
        }
        // In descending order the verified suffix is contiguous through the last change.
        if (events.length !== list.length) gaps.add('Some token blocks could not be verified');
        if (events.length) push(id, token.symbol, 'Archive RPC', events);
      }
      if (sparse.length && failures < 4) {
        gaps.add('Archive samples only for unindexed assets');
        const samples = new Map<string, Sample[]>();
        const day = Math.floor(until / DAY) * DAY;
        for (const offset of [0, 1, 2, 3, 4, 5, 6, 13, 29, 59, 89, 179, 364, 729, 1094, 1459, 1824]) {
          const at = day - offset * DAY - 1;
          if (at < start || transport.signal.aborted) break;
          const height = await archiveBlock(transport, chain, host, at).catch(() => null);
          if (!height) {
            gaps.add('Some archive blocks unavailable');
            continue;
          }
          for (const [id] of sparse) {
            try {
              const q = await balance(transport, host, wallet, id, '0x' + height.toString(16));
              if (!samples.has(id)) samples.set(id, []);
              samples.get(id)!.push([at, q]);
            } catch (error) {
              if (error instanceof SourceError && error.code.endsWith('_rate_limited')) throw error;
              gaps.add('Some archive samples unavailable');
            }
          }
        }
        for (const [id, events] of samples) push(id, tokens.get(id)!.symbol, 'Archive RPC', events, true);
      }
    } catch {
      gaps.add('Archive unavailable or rate limited');
    }
  }
  return { series, gaps: [...gaps] };
}

const prices = new Map<string, Map<number, string>>();
export async function priceSeries(s: BalanceSeries, transport: typeof fetch) {
  const provider =
    s.chain === 'btc'
      ? 'coingecko:bitcoin'
      : cryptoInstrument({
          chainId: s.chain,
          contractAddress: s.token === 'native' ? null : s.token,
          native: s.token === 'native',
          symbol: s.symbol
        })?.providerId;
  if (!provider) return false;
  const wanted = new Set<number>();
  for (const [time, quantity] of s.events) if (new Decimal(quantity).gt(0)) wanted.add(time);
  if (!s.sampled)
    for (let t = Math.floor(s.events[0][0] / DAY) * DAY + DAY - 1; t < s.until; t += DAY) {
      if (new Decimal(asOf(s.events, t)?.[1] ?? '0').gt(0)) wanted.add(t);
    }
  if (!prices.has(provider)) {
    if (prices.size > 120) prices.clear();
    prices.set(provider, new Map());
  }
  const cache = prices.get(provider)!;
  for (const [at, value] of s.prices) cache.set(at, value);
  const requested = [...wanted].sort((a, b) => a - b);
  const missing = requested.filter((t) => !cache.has(t));
  let complete = true;
  for (let i = 0; i < missing.length; i += 70) {
    const dates = missing.slice(i, i + 70);
    const query = new URLSearchParams({ coins: JSON.stringify({ [provider]: dates.map((t) => t - 1800) }), searchWidth: '4h' });
    try {
      const raw = jsonObject(
        await fetchJson(transport, 'https://coins.llama.fi/batchHistorical?' + query, {
          source: 'crypto',
          maxBytes: 200000,
          timeoutMs: 12000,
          retries: 1
        }),
        'crypto'
      );
      const row = jsonObject(raw.coins, 'crypto')[provider] as {
        prices?: { price: number; timestamp: number; confidence?: number }[];
        confidence?: number;
      };
      if (!Array.isArray(row?.prices) || (row.confidence ?? 1) < 0.9) {
        complete = false;
        break;
      }
      for (const time of dates) {
        const best = row.prices
          .filter(
            (p) =>
              p &&
              Number.isSafeInteger(p.timestamp) &&
              p.timestamp <= time &&
              time - p.timestamp <= 14400 &&
              Number.isFinite(p.price) &&
              p.price > 0 &&
              (p.confidence ?? 1) >= 0.9
          )
          .sort((a, b) => b.timestamp - a.timestamp)[0];
        if (best) cache.set(time, new Decimal(best.price).toFixed());
        else complete = false;
      }
    } catch {
      complete = false;
      break;
    }
    await pause(100);
  }
  s.prices = requested.flatMap((t) => (cache.has(t) ? [[t, cache.get(t)!] as Sample] : []));
  return complete;
}
