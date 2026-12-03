import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { createSnapshot } from '../../src/lib/domain/history.ts';
import { exportPortfolioJson, remapImport, validateImport } from '../../src/lib/domain/transfer.ts';
import type { PortfolioData } from '../../src/lib/domain/types.ts';
import { newPosition } from '../../src/lib/domain/records.ts';
import { holdingHistoryActions } from '../../src/lib/server/holding-history.ts';
import { cryptoInstrument } from '../../src/lib/server/prices.ts';
import { openTestDatabase } from './harness';
import { realDatabase } from '../integrations/support';
import type { HoldingHistory } from '../../src/lib/domain/holding-history.ts';

const owner = crypto.randomUUID(), other = crypto.randomUUID(), accountId = crypto.randomUUID(), positionId = crypto.randomUUID();
const at = '2021-01-02T00:00:00.000Z', later = '2022-03-04T00:00:00.000Z';
const instrument = cryptoInstrument({ chainId:'1',contractAddress:null,native:true,symbol:'ETH' })!;
let db: PGlite;
const scope = { p_owner_id:owner, p_position_id:positionId };
const read = () => realDatabase(db)<HoldingHistory>('get_holding_history',scope);

describe('dated holding observations', () => {
  beforeAll(async () => {
    db = await openTestDatabase([owner, other]);
    const account = { id:accountId,ownerId:owner,name:'Wallet',kind:'evm',address:'0x'+'1'.repeat(40),valuationMode:'detailed',
      source:'manual',totalValueUsd:null,totalObservedAt:null,observationId:null,detailComplete:true,stale:false,archived:false,version:1 };
    const position = newPosition({ id:positionId,ownerId:owner,accountId,name:'ETH',instrumentId:instrument.id,assetType:'crypto',quantity:'9',
      valuationMode:'market',observedAt:later,version:1 });
    await db.query('insert into accounts(id,owner_id,version,data) values($1,$2,1,$3)',[accountId,owner,account]);
    await db.query('insert into positions(id,owner_id,account_id,version,data) values($1,$2,$3,1,$4)',[positionId,owner,accountId,position]);
    await db.query('select store_quotes($1,$2)',['[]',JSON.stringify([instrument])]);
  });
  afterAll(async () => db.close());

  it('previews without a write and imports only those rows without repeating any external calls', async () => {
    let calls = 0;
    const action = holdingHistoryActions(realDatabase(db), {password:'test'}, async input => {
      calls++;
      return String(input).includes('/batchHistorical') ? Response.json({coins:{'coingecko:ethereum':{prices:[{timestamp:Date.parse(later)/1000,price:2500}]}}})
        : Response.json({items:[{block_number:2,block_timestamp:later,value:'2000000000000000000'}, {block_number:1,block_timestamp:at,value:'1000000000000000000'}],next_page_params:null});
    });
    const preview = await action(owner, {action:'preview_holding_history',positionId}) as HoldingHistory & {previewId:string};
    const results = [{quantity:'1',valueUsd:null,source:'blockscout'},{quantity:'2',valueUsd:'5000',source:'blockscout'}];
    expect(preview.points).toMatchObject(results);
    expect(await read()).toEqual({points:[]});
    const apply = {action:'backfill_holding_history',positionId,previewId:preview.previewId};
    await expect(action(other,apply)).rejects.toThrow('expired');
    expect(await action(owner,apply)).toMatchObject({points:results});
    expect(await action(owner,apply)).toMatchObject({points:results});
    expect(calls).toBe(2);
    await db.query('update profiles set version=version+1 where id=$1',[owner]);
    await expect(action(owner,apply)).rejects.toThrow('VERSION_CONFLICT');
    const pos = await db.query<{quantity:string}>('select quantity::text from positions where id=$1',[positionId]);
    expect(pos.rows[0].quantity).toBe('9');
    expect((await db.query('select id from snapshots')).rows).toHaveLength(0);
  });

  it('preserves manual corrections, historical prices and rejects stale scans and cross-owner reads', async () => {
    const rpc = realDatabase(db);
    const save = (source:string, points:unknown[], scanStart?:string) => rpc<HoldingHistory>('store_holding_history',{...scope,p_source:source,p_points:points,p_scan_start:scanStart});
    // Newer than the previous import; this models a subsequent complete re-scan.
    const tomorrow = new Date(Date.now()+86_400_000).toISOString();
    const corrected = (await rpc<HoldingHistory>('get_holding_history',{...scope,p_source:'blockscout',p_points:[{at:later,quantity:'4',unitPriceUsd:null}]})).points;
    await save('manual',[{at,quantity:'3',unitPriceUsd:'10'}]);
    const seen = await save('blockscout',corrected,tomorrow);
    expect(seen.points).toMatchObject([{source:'manual',quantity:'3',valueUsd:'30'}, {source:'blockscout',quantity:'4',valueUsd:'10000'}]);
    await expect(save('blockscout',[{at,quantity:'5',valueUsd:null}],at)).rejects.toThrow('VERSION_CONFLICT');
    await expect(rpc('get_holding_history',{...scope,p_owner_id:other})).rejects.toThrow('NOT_FOUND');
    await expect(save('manual',[{at,quantity:'-1'}])).rejects.toThrow('INVALID_HOLDING_HISTORY');
    expect((await read()).points).toMatchObject(seen.points);
  });

  it('retains the historical market price captured on save even when the local price series is gone', async () => {
    const date = '2019-01-02T00:00:00Z';
    await db.query('insert into price_history(instrument_id,at,price) values($1,$2,149)',[instrument.id,date]);
    const action = holdingHistoryActions(realDatabase(db),{password:'test'},async () => { throw new Error('Unexpected provider call'); });
    await action(owner,{action:'save_holding_history',positionId,at:date,quantity:'2'});
    await db.query('delete from price_history where instrument_id=$1',[instrument.id]);
    const stored = await db.query<{price:string}>('select unit_price_usd::text as price from holding_history where at=$1 and position_id=$2',[date,positionId]);
    expect(stored.rows).toEqual([{price:'149'}]);
    expect((await read()).points[0]).toMatchObject({quantity:'2',unitPriceUsd:'149',valueUsd:'298'});
  });

  it('retains the owner attribution through rescans and backup, and removes evidence from a replaced block', async () => {
    const rpc = realDatabase(db);
    const when = '2023-03-04T00:00:00Z';
    const row = { chainId:'1', contractAddress:'0x' + 'd'.repeat(40), transactionHash:'0x' + 'e'.repeat(64), logIndex:7,
      direction:'sent' as const, counterparty:'0x' + 'a'.repeat(40), quantity:'0.5' };
    const point = { at:when, quantity:'0', unitPriceUsd:null, valueUsd:'0', transfers:[row] };
    const save = (points:unknown[]) => rpc<HoldingHistory>('store_holding_history',{...scope,p_source:'blockscout',p_points:points,
      p_scan_start:new Date(Date.now()+2*86_400_000).toISOString()});
    const note = { label:'Exchange deposit', relatedChainId:'10', relatedHash: '0x' + 'f'.repeat(64) };
    const annotation = { ...scope, p_at:when, p_hash:row.transactionHash, p_log_index:7, p_note:note, p_previous:null };
    await save([point]);
    await expect(rpc('annotate_holding_transfer',{...annotation,p_owner_id:other})).rejects.toThrow('NOT_FOUND');
    await rpc('annotate_holding_transfer',annotation);
    await expect(rpc('annotate_holding_transfer',annotation)).rejects.toThrow('VERSION_CONFLICT');
    expect((await save([point])).points.at(-1)?.transfers).toEqual([{ ...row,ownerNote:note }]);
    const backup = await rpc<{holdingHistory:HoldingHistory['points']}>('get_backup_portfolio',{p_owner_id:owner});
    expect(backup.holdingHistory.find(p => p.at.startsWith('2023-03'))?.transfers).toEqual([{...row,ownerNote:note}]);
    const portable = JSON.parse(exportPortfolioJson(await rpc<PortfolioData>('get_backup_portfolio',{p_owner_id:owner}),owner));
    const decoded = validateImport(portable);
    expect(decoded.issues).toEqual([]);
    const remapped = remapImport(decoded.data!, other, () => crypto.randomUUID());
    remapped.snapshots.push(createSnapshot(remapped,{id:crypto.randomUUID(),ownerId:other,timestamp:new Date().toISOString(),reason:'import',idempotencyKey:'transfer-restore',detailed:true}));
    await rpc('restore_portfolio',{p_owner_id:other,p_expected_version:0,p_idempotency_key:'transfer-restore',p_data:remapped});
    expect((await rpc<HoldingHistory>('get_holding_history',{p_owner_id:other,p_position_id:remapped.positions[0].id})).points.at(-1)?.transfers)
      .toEqual([{...row,ownerNote:note}]);
    await save([{...point,transfers:[{...row,transactionHash:'0x'+'a'.repeat(64)}]}]);
    expect((await read()).points.at(-1)?.transfers?.[0].ownerNote).toBeUndefined();
  });

  it('keeps captured signed values and unknown fee-adjusted values through later position edits and backup', async () => {
    const rpc = realDatabase(db);
    const incomeAt = '2020-02-01T00:00:00Z', debtAt = '2020-02-02T00:00:00Z', feeAt = '2020-02-03T00:00:00Z';
    const change = (fields: Record<string,string>) => db.query('update positions set data=data||$1::jsonb where id=$2',[fields,positionId]);
    const record = (date:string) => rpc('store_holding_history',{...scope,p_source:'manual',p_points:[{at:date,quantity:'3',unitPriceUsd:'4'}]});
    await record(incomeAt);
    await change({ direction:'liability' });
    await record(debtAt);
    await change({ direction:'asset',feePercent:'2',entryPrice:'1' });
    await record(feeAt);
    await change({ direction:'asset',feePercent:'0' });
    const expected = [{quantity:'3',unitPriceUsd:'4',valueUsd:'12'}, {quantity:'3',unitPriceUsd:'4',valueUsd:'-12'}, {quantity:'3',unitPriceUsd:'4',valueUsd:null}];
    const inPeriod = (rows:HoldingHistory['points']) => rows.filter(p => p.at.startsWith('2020-02'));
    expect(inPeriod((await read()).points)).toMatchObject(expected);
    const backup = await rpc<{holdingHistory:HoldingHistory['points']}>('get_backup_portfolio',{p_owner_id:owner});
    expect(inPeriod(backup.holdingHistory)).toMatchObject(expected);
  });
});
