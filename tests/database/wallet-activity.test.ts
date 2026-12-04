import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { PGlite } from '@electric-sql/pglite';
import type { Account, PortfolioData } from '../../src/lib/domain/types.ts';
import type { WalletActivity, WalletTransferLog } from '../../src/lib/domain/wallet-activity.ts';
import { exportPortfolioJson, validateImport, remapImport } from '../../src/lib/domain/transfer.ts';
import { newInstrument, newPosition } from '../../src/lib/domain/records.ts';
import { createSnapshot } from '../../src/lib/domain/history.ts';
import { createDatabase } from '../../src/lib/server/database.ts';
import { syncWalletActivity, walletActivityAction } from '../../src/lib/server/wallet-activity.ts';
import { openTestDatabase } from './harness';

const owner = crypto.randomUUID(), other = crypto.randomUUID();
const day = 86_400_000, now = Date.now() - 180_000, at = new Date(now).toISOString(), hex = (n:number) => '0x' + n.toString(16);
const makeHash = (n:number) => '0x' + n.toString(16).padStart(64,'0');
const wallet = (digit:string):Account => ({id:crypto.randomUUID(),ownerId:owner,name:'Wallet '+digit,kind:'evm',address:'0x'+digit.repeat(40),
  valuationMode:'detailed',source:'debank',totalValueUsd:null,totalObservedAt:null,unverifiedZeroAt:at,observationId:null,
  detailComplete:false,stale:true,archived:false,version:1});
const first = wallet('a'), second = wallet('b');
const contract = '0x'+'c'.repeat(40), external = '0x'+'d'.repeat(40);
const event = (block:number, from:string, to:string, idx:number, value:string, when=now-day, decimals:string|null='8') => ({
  timestamp:new Date(when).toISOString().replace('Z','000Z'),block_number:block,block_hash:makeHash(block),
  transaction_hash:makeHash(1000+block),log_index:idx,from:{hash:from},to:{hash:to},
  token:{address_hash:contract,type:'ERC-20',symbol:'TEST'},total:{value,decimals}
});
let db: PGlite, rpc: ReturnType<typeof createDatabase>;
let offline = false;
let pageLimited = true;
const shared = event(90,first.address!,second.address!,2,'50000000');
const receive = event(90,external,first.address!,1,'235',now-day,null);
const pages:string[] = [];
const transport: typeof fetch = async (input,init) => {
  const url = new URL(String(input));
  if (init?.method === 'POST') {
    const q = JSON.parse(String(init.body));
    const op = url.hostname.includes('optimism');
    return Response.json({jsonrpc:'2.0',id:q.id,result:q.method === 'eth_chainId' ? hex(op ? 10 : 1) :
      {number:hex(100),hash:makeHash(100),timestamp:hex(Math.floor(now/1000))}});
  }
  if (offline) return new Response('',{status:503});
  if (url.host === 'explorer.optimism.io') return Response.json({items:[],next_page_params:null});
  const active = url.pathname.includes(first.address!);
  const index = Number(url.searchParams.get('index'));
  pages.push(index + '/' + active);
  if (!active) return Response.json({items:[shared],next_page_params:null});
  if (index === 10 && pageLimited) return new Response('', { status: 429 });
  if (index === 10) return Response.json({items:[event(70,first.address!,external,0,'9')],next_page_params:{index:9,block_number:70}});
  if (index === 9) return Response.json({items:[event(65,first.address!,external,0,'10',now-31*day)],next_page_params:{index:8,block_number:65}});
  // Same symbol and value on an unrelated contract. A zero-value log is also common address poisoning.
  const counterfeit={...event(89,external,first.address!,0,'50000000'),token:{address_hash:'0x'+'e'.repeat(40),type:'ERC-20',symbol:'TEST'}};
  return Response.json({items:[event(105,external,first.address!,0,'7'),shared,receive,counterfeit,event(88,external,first.address!,0,'0')],next_page_params:{index:10,block_number:90}});
};
const read = (accountId?:string) => rpc<WalletActivity>('get_wallet_activity',{p_owner_id:owner,p_account_id:accountId});

describe('automatically discovered direct wallet transfers', () => {
  beforeAll(async () => {
    db = await openTestDatabase([owner,other]); rpc=createDatabase(db);
    for (const account of [first,second]) await db.query('insert into accounts(id,owner_id,version,data) values($1,$2,1,$3)',[account.id,owner,account]);
  });
  afterAll(async () => db.close());

  it('records new and closed-out tokens without any position, resumes a bounded window, and merges a tracked internal transfer',async () => {
    await syncWalletActivity(first,rpc,transport);
    expect((await read()).events).toHaveLength(0);
    const token = newInstrument({id:'tracked-token',name:'Test token',symbol:'TEST',assetType:'crypto',chainId:'1',contractAddress:contract});
    const closed = newPosition({id:crypto.randomUUID(),ownerId:owner,accountId:first.id,name:'Past deposit',observedAt:at,source:'debank',
      quantity:'0',assetType:'crypto',chainId:'1',privateInstrument:token,closed:true,valuationMode:'manual_total',manualTotalValue:'0'});
    await db.query('insert into positions(id,owner_id,account_id,version,data) values($1,$2,$3,1,$4)',[closed.id,owner,first.id,closed]);
    const partial = await read();
    expect(partial.events).toHaveLength(1);
    expect(partial.scans.find(s => s.chainId === '1')).toMatchObject({pending:true,completeThrough:null,error:'Transfer source rate limit reached.'});
    expect(partial.events[0].movements).toMatchObject([
      {logIndex:1,from:external,toAccountId:first.id,quantity:null,rawQuantity:'235'},
      {logIndex:2,fromAccountId:first.id,toAccountId:second.id,quantity:'0.5',tokenId:contract}]);
    // The receiving account can open the entire observed transaction before its own scan ever runs.
    expect((await read(second.id)).events).toEqual([partial.events[0]]);
    await syncWalletActivity(second,rpc,transport);
    pageLimited = false;
    await syncWalletActivity(first,rpc,transport);
    expect(pages).toContain('9/true');
    expect(pages).not.toContain('8/true');
    const complete = (await read()).events;
    expect(complete).toHaveLength(2);
    expect(complete[0]).toEqual(partial.events[0]);
    expect((await read(second.id)).events).toHaveLength(1);
    expect((await read(first.id)).scans.find(s => s.chainId === '1')).toMatchObject({pending:false,error:null});
    expect((await db.query<{data: typeof closed}>('select data from positions')).rows.map(r=>r.data)).toEqual([closed]);
    expect((await db.query(`select count(*)::int n from wallet_transfer_logs where entry->>'tokenId'=$1`,['0x'+'e'.repeat(40)])).rows).toEqual([{n:1}]);
    expect((await db.query('select * from snapshots')).rows).toHaveLength(0);
    offline=true;
    await syncWalletActivity(first,rpc,transport);
    const status = await read(first.id);
    expect(status.scans.every(s => !!s.error && !!s.completeThrough)).toBe(true);
    expect(status.events).toEqual(complete);
    offline=false;
    await expect(read(crypto.randomUUID())).rejects.toThrow('NOT_FOUND');
    await expect(walletActivityAction(other,{action:'wallet_activity',accountId:first.id},rpc)).rejects.toThrow('NOT_FOUND');
  });

  it('atomically checkpoints one concurrent scan and pages without losing transactions at identical timestamps',async () => {
    const scope={p_owner_id:owner,p_account_id:first.id,p_chain_id:'1',p_address:first.address};
    const checkpoint=await rpc<{version:number}>('get_wallet_scan',scope);
    const events:WalletTransferLog[]=Array.from({length:31},(_,n) => ({chainId:'1',at,blockNumber:99,blockHash:makeHash(99),
      txHash:makeHash(2000+n),logIndex:n,rawQuantity:'1',quantity:'1',symbol:'T',tokenId:contract,from:first.address!,to:external}));
    const commit = () => rpc('store_wallet_scan',{...scope,p_version:checkpoint.version,p_events:events,p_error:null,p_complete:at,p_scan:null});
    expect((await Promise.all([commit(),commit()])).sort()).toEqual([false,true]);
    const page1 = await read(first.id), page2 = await walletActivityAction(owner,{action:'wallet_activity',accountId:first.id,before:page1.nextBefore},rpc);
    expect(page1.events).toHaveLength(30);
    expect(page2.nextBefore).toBeNull();
    expect(new Set([...page1.events,...page2.events].map(e=>e.txHash)).size).toBe(33);
    const backup=JSON.parse(exportPortfolioJson(await rpc<PortfolioData>('get_backup_portfolio',{p_owner_id:owner}),owner));
    const decoded=validateImport(backup);
    expect(decoded.issues).toEqual([]);
    const restored=remapImport(decoded.data!,other,()=>crypto.randomUUID());
    restored.snapshots.push(createSnapshot(restored,{id:crypto.randomUUID(),ownerId:other,timestamp:at,reason:'import',idempotencyKey:'restore',detailed:true}));
    await rpc('restore_portfolio',{p_owner_id:other,p_expected_version:0,p_idempotency_key:'restore',p_data:restored});
    const restoredPage=await rpc<WalletActivity>('get_wallet_activity',{p_owner_id:other});
    expect(restoredPage.events.map(e=>e.txHash)).toEqual(page1.events.map(e=>e.txHash));
    expect(restoredPage.events[0].movements[0].fromAccountId).toBe(restored.accounts.find(a => a.address===first.address)?.id);
  });
});
