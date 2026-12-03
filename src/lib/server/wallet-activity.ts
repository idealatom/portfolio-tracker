import { Decimal } from '../domain/decimal.ts';
import { evmHistoryNetwork } from '../domain/holding-history.ts';
import type { Account } from '../domain/types.ts';
import { isIsoDate, isUuid } from '../domain/validation.ts';
import type { WalletActivity, WalletActivityCursor, WalletTransferLog } from '../domain/wallet-activity.ts';
import { RequestError } from '../shared/operations.ts';
import { NO_HISTORY, type Database } from './database.ts';
import { legacyTransferPage } from './wallet-activity-legacy.ts';
import { finalizedBlock } from './evm-rpc.ts';
import { fetchJson, jsonObject, SourceError, withBudget } from './http.ts';
import type { StoredPortfolio } from './types.ts';

const hash = /^0x[\da-f]{64}$/i, evmAddress = /^0x[\da-f]{40}$/i;
const uint = /^(0|[1-9]\d{0,77})$/;
const day = 86_400_000;
const invalid = () => new SourceError('wallet_activity_invalid_response');
type PageCursor = Record<string, number | string>;
interface Checkpoint {
  version: number;
  completeThrough: string | null;
  scan: { since: string; through: string; next: PageCursor } | null;
}

function pageCursor(value: unknown): PageCursor | null {
  if (value === null) return null;
  const raw = jsonObject(value, 'wallet_activity'), result: PageCursor = {};
  for (const [key, field] of Object.entries(raw)) {
    if (field === null || (key === 'type' && field === 'ERC-20')) continue;
    if (!['block_number','index','items_count','batch_log_index','index_in_batch','batch_block_hash','batch_transaction_hash'].includes(key)
      || !(typeof field === 'number' && Number.isSafeInteger(field) && field >= 0
      || typeof field === 'string' && (uint.test(field) || hash.test(field)))) throw invalid();
    result[key] = field;
  }
  if (!Object.keys(result).length) throw invalid();
  return result;
}

async function readPage(address: string, chainId: string, transport: typeof fetch, cursor: PageCursor|null) {
  const network = evmHistoryNetwork(chainId)!;
  const url = new URL(network.explorer + '/addresses/' + address + '/token-transfers');
  url.searchParams.set('type','ERC-20');
  for (const [key,value] of Object.entries(cursor ?? {})) url.searchParams.set(key,String(value));
  const body = jsonObject(await fetchJson(transport,url.href,{source:'wallet_activity',maxBytes:1_500_000,retries:0}),'wallet_activity');
  if (!Array.isArray(body.items) || body.items.length > 50) throw invalid();
  const next = pageCursor(body.next_page_params);
  if (next && (!body.items.length || Object.keys(next).every(k => cursor?.[k] === next[k]))) throw invalid();
  const rows: WalletTransferLog[] = [];
  for (const item of body.items) {
    const row = jsonObject(item,'wallet_activity'), token = jsonObject(row.token,'wallet_activity'), total = jsonObject(row.total,'wallet_activity');
    const from = jsonObject(row.from,'wallet_activity').hash, to = jsonObject(row.to,'wallet_activity').hash;
    const contract = token.address_hash ?? token.address;
    // Blockscout serializes microseconds; persisted timestamps use JavaScript's millisecond precision.
    const timestamp = typeof row.timestamp === 'string' ? row.timestamp.replace(/(\.\d{3})\d{1,6}Z$/, '$1Z') : null;
    if (token.type !== 'ERC-20' || typeof from !== 'string' || !evmAddress.test(from) || typeof to !== 'string' || !evmAddress.test(to)
      || (from.toLowerCase() !== address && to.toLowerCase() !== address) || typeof contract !== 'string' || !evmAddress.test(contract)
      || typeof row.transaction_hash !== 'string' || !hash.test(row.transaction_hash) || typeof row.block_hash !== 'string' || !hash.test(row.block_hash)
      || typeof row.log_index !== 'number' || !Number.isSafeInteger(row.log_index) || row.log_index < 0
      || typeof row.block_number !== 'number' || !Number.isSafeInteger(row.block_number) || row.block_number < 0
      || !isIsoDate(timestamp) || typeof total.value !== 'string' || !uint.test(total.value)) throw invalid();
    const decimals = total.decimals;
    const scale = (typeof decimals === 'string' || typeof decimals === 'number') && /^\d{1,2}$/.test(String(decimals)) && Number(decimals) <= 77 ? Number(decimals) : null;
    rows.push({chainId,at:new Date(timestamp).toISOString(),txHash:row.transaction_hash.toLowerCase(),blockNumber:row.block_number,
      blockHash:row.block_hash.toLowerCase(),logIndex:row.log_index,from:from.toLowerCase(),to:to.toLowerCase(),tokenId:contract.toLowerCase(),
      symbol:typeof token.symbol === 'string' && token.symbol.trim() ? token.symbol.trim().slice(0,40) : 'ERC-20',rawQuantity:total.value,
      quantity:scale === null ? null : new Decimal(total.value).div(new Decimal(10).pow(scale)).toFixed()});
  }
  if (rows.some((r,i) => i > 0 && (rows[i-1].blockNumber < r.blockNumber || rows[i-1].blockNumber === r.blockNumber && rows[i-1].logIndex < r.logIndex))) throw invalid();
  return {rows,next};
}

async function collect(account: Account, chainId: string, rpc: Database, transport: typeof fetch) {
  const address = account.address!.toLowerCase(), scope = {p_owner_id:account.ownerId,p_account_id:account.id,p_address:address,p_chain_id:chainId};
  const current = await rpc<Checkpoint>('get_wallet_scan',scope);
  const save = (updates: Record<string,unknown>) => rpc('store_wallet_scan',{...scope,p_version:current.version,...updates});
  try {
    const head = await finalizedBlock(withBudget(transport,4_000),evmHistoryNetwork(chainId)!.archiveRpc,chainId)
      .catch(() => finalizedBlock(transport,chainId === '1' ? 'https://ethereum-rpc.publicnode.com' : 'https://optimism-rpc.publicnode.com',chainId));
    // Revisit recently finalized blocks to allow for ordinary explorer indexing lag.
    const since = current.scan?.since ?? new Date(current.completeThrough ? Date.parse(current.completeThrough)-day : Date.parse(head.observedAt)-30*day).toISOString();
    const through = current.scan?.through ?? head.observedAt;
    const rows = new Map<string,WalletTransferLog>();
    function merge(page: {rows: WalletTransferLog[]}) {
      for (const row of page.rows) {
        if (row.blockNumber <= head.blockNumber && row.at >= since && row.rawQuantity !== '0') rows.set(row.txHash + ':' + row.logIndex,row);
      }
    }
    async function read(cursor: PageCursor|null): Promise<PageCursor|null> {
      const page = cursor?.legacyPage
        ? await legacyTransferPage(address,chainId,transport,Number(cursor.endBlock),Number(cursor.legacyPage),since)
        : await readPage(address,chainId,transport,cursor).catch(() =>
          legacyTransferPage(address,chainId,transport,Math.min(head.blockNumber,Number(cursor?.block_number ?? head.blockNumber)),1,since));
      merge(page);
      return page.rows.some(row => row.at < since) ? null : page.next;
    }
    let next: PageCursor|null;
    if (current.scan) {
      // Advance the saved page first. Previously verified receipts need not consume another RPC allowance.
      next = await read(current.scan.next);
      try { merge(await readPage(address,chainId,transport,null)); } catch { /* Newer logs also get picked up on the next full pass. */ }
    } else {
      next = await read(null);
      if (next) next = await read(next);
    }
    await save({p_events:[...rows.values()],p_scan:next ? {since,through,next} : null,
      p_complete:next ? current.completeThrough : through,p_error:null});
  } catch (cause) {
    await save({p_events:[],p_scan:current.scan,p_complete:current.completeThrough,
      p_error:cause instanceof SourceError && cause.code.includes('rate_limited') ? 'Transfer source rate limit reached.' : 'Transfer source unavailable. Saved activity is retained.'});
  }
}

export async function syncWalletActivity(account: Account, rpc: Database, transport: typeof fetch, budgetMs = 12_000) {
  if (account.kind !== 'evm' || account.source !== 'debank' || account.archived || !evmAddress.test(account.address ?? '')) return;
  const limited = withBudget(transport,Math.max(1,Math.min(budgetMs,12_000)));
  await Promise.all(['1','10'].map(chainId => collect(account,chainId,rpc,limited)));
}

export async function walletActivityAction(ownerId: string, input: Record<string,unknown>, rpc: Database, transport: typeof fetch) {
  if (input.accountId != null && !isUuid(input.accountId)) throw new RequestError('INVALID_REQUEST','Choose an account.');
  if (input.action === 'sync_wallet_activity') {
    if (!isUuid(input.accountId)) throw new RequestError('INVALID_REQUEST','Choose a DeBank wallet.');
    const state = await rpc<StoredPortfolio>('get_portfolio',{p_owner_id:ownerId,...NO_HISTORY});
    const account = state.accounts.find(a => a.id === input.accountId && a.kind === 'evm' && a.source === 'debank' && !a.archived);
    if (!account || !evmAddress.test(account.address ?? '')) throw new RequestError('NOT_FOUND','Active DeBank wallet not found.',404);
    await syncWalletActivity(account,rpc,transport);
  }
  const before = input.before as Partial<WalletActivityCursor> | undefined;
  if (before != null && (!isIsoDate(before.at) || !evmHistoryNetwork(before.chainId) || typeof before.txHash !== 'string' || !hash.test(before.txHash)))
    throw new RequestError('INVALID_REQUEST','Invalid wallet activity cursor.');
  return rpc<WalletActivity>('get_wallet_activity',{p_owner_id:ownerId,p_account_id:input.accountId,p_before:before});
}
