import type { Account } from '../domain/types.ts';
import { RequestError } from '../shared/operations.ts';
import { bitcoinExplorerUrl, bitcoinQuantity, scanBitcoinAccount } from './bitcoin.ts';
import { fetchJson, jsonObject, withBudget } from './http.ts';

// Count address hits, including both sides of transfers involving two wallet addresses.
const MAX_ADDRESS_TRANSACTIONS = 3_000;
const MAX_POINTS = 1_000;
const PAGE_SIZE = 25;
const incomplete = () => new RequestError('BITCOIN_HISTORY_INCOMPLETE',
  'The Bitcoin explorer returned incomplete or changing transaction history. Try the preview again.', 502);
const tooLarge = () => new RequestError('BITCOIN_HISTORY_LIMIT',
  'This wallet exceeds the history preview limit. You can enter dated balances by hand.', 422);

function ownedValue(output: unknown, address: string) {
  const row = jsonObject(output, 'bitcoin');
  if (row.scriptpubkey_address !== address) return 0n;
  if (typeof row.value !== 'number' || !Number.isSafeInteger(row.value) || row.value < 0) throw incomplete();
  return BigInt(row.value);
}

async function readTip(base: string, transport: typeof fetch) {
  const blocks = await fetchJson(transport, base + '/blocks', { source: 'bitcoin', maxBytes: 64_000 });
  const tip = Array.isArray(blocks) && blocks[0];
  if (!tip || typeof tip.id !== 'string' || !/^[0-9a-f]{64}$/.test(tip.id)
    || !Number.isSafeInteger(tip.height) || tip.height < 0 || !Number.isSafeInteger(tip.timestamp)
    || tip.timestamp <= 0 || tip.timestamp * 1000 > Date.now()) throw incomplete();
  return { hash: tip.id as string, height: tip.height as number, time: tip.timestamp as number };
}

/** Confirmed transaction deltas per derived address. Reconciling each side against address stats also catches missing pages. */
export async function fetchBitcoinHoldingHistory(account: Pick<Account, 'bitcoinXpub' | 'bitcoinScanMode'>, transport: typeof fetch, esploraUrl?: string, budget = 48_000) {
  const base = bitcoinExplorerUrl(esploraUrl);
  // One time budget covers both HD discovery and pagination.
  const limited = withBudget(transport, budget);
  const tip = await readTip(base, limited);
  const { active } = await scanBitcoinAccount(account.bitcoinXpub!, account.bitcoinScanMode ?? 'auto', limited, budget, base);
  if (Array.from(active.values()).reduce((sum, address) => sum + address.transactions, 0) > MAX_ADDRESS_TRANSACTIONS) throw tooLarge();
  const blocks = new Map<number, { hash: string; time: number; delta: bigint }>();

  for (const [address, stats] of active) {
    const seen = new Set<string>();
    let cursor = '', funded = 0n, spent = 0n;
    while (seen.size < stats.transactions) {
      const page = await fetchJson(limited, `${base}/address/${address}/txs/chain${cursor}`, { source: 'bitcoin', maxBytes: 8_000_000 });
      if (!Array.isArray(page) || page.length !== Math.min(PAGE_SIZE, stats.transactions - seen.size)) throw incomplete();
      for (const tx of page) {
        if (!tx || typeof tx.txid !== 'string' || !/^[0-9a-f]{64}$/.test(tx.txid) || seen.has(tx.txid)
          || !Array.isArray(tx.vin) || !Array.isArray(tx.vout) || tx.status?.confirmed !== true) throw incomplete();
        const { block_height: height, block_hash: hash, block_time: time } = tx.status;
        if (!Number.isSafeInteger(height) || height < 0 || height > tip.height || typeof hash !== 'string' || !/^[0-9a-f]{64}$/.test(hash)
          || !Number.isSafeInteger(time) || time <= 0 || time * 1000 > Date.now()) throw incomplete();
        const block = blocks.get(height) ?? { hash, time, delta: 0n };
        if (block.hash !== hash || block.time !== time) throw incomplete();
        let received = 0n, sent = 0n;
        for (const output of tx.vout) received += ownedValue(output, address);
        for (const input of tx.vin) {
          if (input?.is_coinbase !== true) sent += ownedValue(input?.prevout, address);
        }
        funded += received;
        spent += sent;
        block.delta += received - sent;
        blocks.set(height, block);
        seen.add(tx.txid);
      }
      cursor = '/' + page[page.length - 1].txid;
    }
    if (funded !== stats.funded || spent !== stats.spent) throw incomplete();
  }

  let balance = 0n, time = 0;
  const points = new Map<string, string>();
  for (const [, block] of [...blocks].sort(([left], [right]) => left - right)) {
    // Miners' clocks can go backwards. Preserve chain order and collapse overlapping timestamps.
    time = Math.max(time, block.time);
    if (block.delta === 0n) continue;
    balance += block.delta;
    if (balance < 0n) throw incomplete();
    points.set(new Date(time * 1000).toISOString(), bitcoinQuantity(balance));
    if (points.size > MAX_POINTS) throw tooLarge();
  }
  if (points.size) {
    const end = await readTip(base, limited);
    if (tip.hash !== end.hash) throw incomplete();
    // A closing observation bounds the last holding period, including wallets with a single deposit.
    points.set(new Date(Math.max(time, end.time) * 1000).toISOString(), bitcoinQuantity(balance));
    if (points.size > MAX_POINTS) throw tooLarge();
  }
  return [...points].map(([at, quantity]) => ({ at, quantity }));
}
