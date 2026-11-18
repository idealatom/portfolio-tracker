import { performance } from 'node:perf_hooks';
import { openTestDatabase } from './harness.ts';
import { evaluatePortfolio } from '../../src/lib/domain/valuation.ts';
import { exportPortfolioJson, validateImport } from '../../src/lib/domain/transfer.ts';
import type { PortfolioData } from '../../src/lib/domain/types.ts';
import { keccak_256 } from '@noble/hashes/sha3';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils';

// All generated records are explicitly disposable and exist only in memory.
const db = await openTestDatabase([]);
const detailedDays = process.env.FULL_YEAR_DETAILS === '1' ? 365 : 90;
const start = performance.now();
await db.exec(`
  create temporary table benchmark_owners as select gen_random_uuid() id from generate_series(1,10);
  insert into profiles(id) select id from benchmark_owners;
  create temporary table benchmark_accounts as select gen_random_uuid() id,id owner_id from benchmark_owners;
  insert into accounts(id,owner_id,version,data) select id,owner_id,1,jsonb_build_object(
    'id',id,'ownerId',owner_id,'name','Benchmark bank','kind','bank','address',null,'valuationMode','detailed','source','manual',
    'totalValueUsd',null,'totalObservedAt',null,'observationId',null,'detailComplete',true,'stale',false,'archived',false,'version',1)
  from benchmark_accounts;
  create temporary table benchmark_positions as select gen_random_uuid() id,a.owner_id,a.id account_id,n from benchmark_accounts a cross join generate_series(1,100) n;
  insert into positions(id,owner_id,account_id,version,data) select id,owner_id,account_id,1,jsonb_build_object(
    'id',id,'ownerId',owner_id,'accountId',account_id,'instrumentId',null,'name','Cash '||n,'assetType','cash','kind','standard',
    'direction','asset','quantity','1234.567890123456789','valuationMode','fx','currency','USD','manualUnitPrice',null,'manualTotalValue',null,
    'chainId',null,'protocol',null,'pool',null,'observedAt',now(),'priceObservedAt',null,'observationId',null,'source','manual','stale',false,
    'note','Benchmark historical holding','unlockAt',null,'withdrawalRestriction','','closed',false,'version',1) from benchmark_positions;
  create temporary table benchmark_compositions(owner_id uuid,key text);
`);
const compositions = await db.query<{ owner_id: string; composition: string }>(`select owner_id,'['||string_agg(replace(jsonb_build_array('position:'||p.id,p.account_id,null,'cash','asset')::text,', ',','),',' order by p.id)||']' composition from benchmark_positions p group by owner_id`);
for (const row of compositions.rows) await db.query('insert into benchmark_compositions values($1,$2)', [row.owner_id, `0x${bytesToHex(keccak_256(utf8ToBytes(row.composition)))}`]);
await db.exec(`
  create temporary table benchmark_snapshots as select gen_random_uuid() id,o.id owner_id,now()-n*interval '1 day' timestamp,n from benchmark_owners o cross join generate_series(0,364) n;
  insert into snapshots(id,owner_id,timestamp,idempotency_key,data) select id,owner_id,timestamp,id::text,jsonb_build_object(
    'id',id,'ownerId',owner_id,'timestamp',timestamp,'idempotencyKey',id,'reason','daily','calculationVersion','1','carryOnly',false,
    'detailed',n<${detailedDays},'valueUsd','123456.7890123456789','quality','complete','valuedCount',100,'totalCount',100,'assetsUsd','123456.7890123456789',
    'liabilitiesUsd','0','compositionKey',(select key from benchmark_compositions c where c.owner_id=benchmark_snapshots.owner_id),'latestObservedAt',timestamp,
    'accountSummaries',jsonb_build_object('Bank','123456.7890123456789'),'categorySummaries',jsonb_build_object('cash','123456.7890123456789')) from benchmark_snapshots;
  insert into snapshot_items(owner_id,snapshot_id,item_key,data) select s.owner_id,s.id,p.id::text,jsonb_build_object(
    'key','position:'||p.id,'accountId',p.account_id,'accountName','Benchmark bank','accountKind','bank','positionId',p.id,'instrumentId',null,'instrumentKey',null,
    'name','Cash '||p.n,'assetType','cash','category','cash','kind','position','direction','asset','chainId',null,'protocol',null,
    'valueUsd','1234.567890123456789','quantity','1234.567890123456789','unitPrice','1','quoteUnitFactor','1','fxRate','1','currency','USD',
    'includedInTotal',true,'includedInAllocation',true,'observedAt',s.timestamp,'priceObservedAt',s.timestamp,'priceKind','fx','source','manual','stale',false)
  from benchmark_snapshots s join benchmark_positions p on p.owner_id=s.owner_id where s.n<${detailedDays};
  analyze accounts; analyze positions; analyze snapshots; analyze snapshot_items;
`);
const seededMs = performance.now() - start;
const ownerId = (await db.query<{ id: string }>('select id from benchmark_owners limit 1')).rows[0].id;
const measure = async (label: string, from: string | null, details = false) => {
  const began = performance.now();
  const result = await db.query<{ state: { snapshots: { items: unknown[] }[] } }>('select get_portfolio($1,$2,null,$3) state', [ownerId, from, details]);
  const elapsed = performance.now() - began;
  const state = result.rows[0].state;
  console.log(JSON.stringify({ label, milliseconds: Math.round(elapsed), responseBytes: Buffer.byteLength(JSON.stringify(state)), snapshots: state.snapshots.length, historicalItems: state.snapshots.reduce((n,s) => n + s.items.length, 0) }));
};
console.log(JSON.stringify({ seededMs: Math.round(seededMs), users: 10, currentPositions: 1000, dailyHeaders: 3650, detailedDaysPerUser: detailedDays, historicalItems: detailedDays * 1000 }));
await measure('overview-one-day', new Date(Date.now() - 86_400_000).toISOString());
await measure('year-history', null);
await measure('full-history-export', null, true);
const exported = (await db.query<{ state: PortfolioData }>('select get_portfolio($1,null,null,true) state', [ownerId])).rows[0].state;
const exportStart = performance.now();
const exportJson = exportPortfolioJson(exported, ownerId);
console.log(JSON.stringify({ label: 'actual-json-export', bytes: Buffer.byteLength(exportJson), milliseconds: Math.round(performance.now() - exportStart) }));
const validationStart = performance.now();
const preview = validateImport(JSON.parse(exportJson));
console.log(JSON.stringify({ label: 'export-validation', milliseconds: Math.round(performance.now() - validationStart), issues: preview.issues.slice(0,3), issueCount: preview.issues.length }));
const sizes = await db.query<{ table_name: string; bytes: number }>(`select relname table_name,pg_total_relation_size(oid)::int bytes from pg_class where relnamespace='public'::regnamespace and relkind='r' order by bytes desc`);
console.log(JSON.stringify({ databaseBytes: (await db.query<{ bytes: number }>('select pg_database_size(current_database())::bigint::float8 bytes')).rows[0].bytes, tables: sizes.rows.filter(r => r.bytes > 100000) }));
await db.query(`insert into positions(id,owner_id,account_id,version,data)
  select new_id,owner_id,account_id,1,jsonb_set(data,'{id}',to_jsonb(new_id::text))
  from (select gen_random_uuid() new_id,owner_id,account_id,data from positions where owner_id=$1) extra`, [ownerId]);
const maximum = (await db.query<{ state: PortfolioData }>('select get_portfolio($1,now(),null) state', [ownerId])).rows[0].state;
const runs = Array.from({ length: 100 }, () => {
  const began = performance.now();
  evaluatePortfolio(maximum, new Date().toISOString());
  return performance.now() - began;
}).sort((a,b) => a-b);
console.log(JSON.stringify({ label: 'maximum-200-position-valuation', positions: maximum.positions.length, medianMs: Number(runs[50].toFixed(3)), p95Ms: Number(runs[95].toFixed(3)), repetitions: runs.length }));
await db.close();
