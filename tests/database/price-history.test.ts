import { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openTestDatabase } from './harness';

const A = '00000000-0000-4000-8000-000000000001';
const B = '00000000-0000-4000-8000-000000000002';
const ACCOUNT = '00000000-0000-4000-8000-000000000011';
const ETH = 'defillama:1:native';
let db: PGlite;

const instrument = (id: string) => ({ id, assetType: 'crypto', name: 'ETH', symbol: 'ETH', currency: 'USD', quoteUnitFactor: '1', provider: 'defillama', providerId: 'coingecko:ethereum', exchange: null, isin: null, chainId: '1', contractAddress: null, native: true, iconUrl: null });
const quote = (observedAt: string, price: string) => ({ id: ETH, instrumentId: ETH, currency: 'USD', price, kind: 'delayed', source: 'DefiLlama', observedAt, fetchedAt: observedAt, dataDate: null, stale: false });
const points = async () => (await db.query<{ at: string; price: string }>(`select to_char(at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI') at, price::text from price_history where instrument_id=$1 order by at`, [ETH])).rows;

describe('shared market price history', () => {
  beforeAll(async () => {
    db = await openTestDatabase([A, B]);
    await db.query('select bootstrap_operator($1)', [A]);
    const account = { id: ACCOUNT, ownerId: A, name: 'Wallet', kind: 'evm', address: `0x${'1'.repeat(40)}`, valuationMode: 'detailed', source: 'debank', totalValueUsd: '10', totalObservedAt: null, observationId: null, detailComplete: false, stale: false, archived: false, version: 1 };
    await db.query('insert into accounts(id,owner_id,version,data) values($1,$2,1,$3)', [ACCOUNT, A, JSON.stringify(account)]);
    const position = { id: '00000000-0000-4000-8000-000000000021', ownerId: A, accountId: ACCOUNT, instrumentId: ETH, name: 'ETH', assetType: 'crypto', kind: 'standard', direction: 'asset', quantity: '1', valuationMode: 'market', currency: 'USD', manualUnitPrice: null, manualTotalValue: null, sourceValueUsd: '10', chainId: '1', protocol: null, pool: null, observedAt: '2026-11-14T00:00:00Z', priceObservedAt: null, observationId: null, source: 'debank', stale: false, note: '', unlockAt: null, locked: false, withdrawalRestriction: '', closed: false, version: 1 };
    await db.query('insert into positions(id,owner_id,account_id,version,data) values($1,$2,$3,1,$4)', [position.id, A, ACCOUNT, JSON.stringify(position)]);
    await db.query('select store_quotes($1,$2)', ['[]', JSON.stringify([instrument(ETH)])]);
  });
  afterAll(async () => { await db.close(); });

  it('accepts a DeBank source value only on a market-priced wallet holding', async () => {
    const row = (await db.query<{ data: Record<string, unknown> }>('select data from positions limit 1')).rows[0].data;
    const insert = (data: Record<string, unknown>) => db.query('insert into positions(id,owner_id,account_id,version,data) values($1,$2,$3,1,$4)', [data.id, A, ACCOUNT, JSON.stringify(data)]);
    const id = '00000000-0000-4000-8000-000000000029';
    await expect(insert({ ...row, id, valuationMode: 'manual_total', instrumentId: null, quantity: null, manualTotalValue: '10' })).rejects.toThrow(/positions_source_value_check/);
    await expect(insert({ ...row, id, sourceValueUsd: '-1' })).rejects.toThrow(/positions_source_value_check/);
  });

  it('throttles each owner’s crypto prices separately and rejects other slot names', async () => {
    const claim = async (source: string) => (await db.query<{ claimed: boolean }>('select claim_quote_refresh($1) claimed', [source])).rows[0].claimed;
    expect(await claim(`crypto:${A}`)).toBe(true);
    expect(await claim(`crypto:${A}`)).toBe(false);
    expect(await claim(`crypto:${B}`)).toBe(true);
    expect((await db.query<{ aligned: boolean }>("select next_allowed_at = date_trunc('hour', now() at time zone 'UTC') at time zone 'UTC' + interval '1 hour' aligned from source_refresh_slots where source=$1", [`crypto:${A}`])).rows[0].aligned).toBe(true);
    expect(await claim('fx')).toBe(true);
    await expect(claim('crypto:anything')).rejects.toThrow(/INVALID_SOURCE/);
  });

  it('keeps one point per hour from stored quotes and thins points older than 35 days to one a day', async () => {
    await db.query('select store_quotes($1)', [JSON.stringify([quote('2026-11-14T10:05:00Z', '2000'), quote('2026-11-14T10:55:00Z', '2010'), quote('2026-11-14T11:05:00Z', '2020')])]);
    expect(await points()).toEqual([{ at: '2026-11-14T10:00', price: '2010' }, { at: '2026-11-14T11:00', price: '2020' }]);
    const old = new Date(Date.now() - 40 * 86_400_000);
    const day = old.toISOString().slice(0, 10);
    await db.query('select store_price_history($1,$2)', [JSON.stringify([`${day}T01:00:00Z`, `${day}T05:00:00Z`, `${day}T09:00:00Z`].map((at, index) => ({ instrumentId: ETH, at, price: String(1500 + index) }))), [ETH]]);
    const kept = (await points()).filter(point => point.at.startsWith(day));
    expect(kept).toEqual([{ at: `${day}T01:00`, price: '1500' }]);
    await expect(db.query('select store_price_history($1,$2)', [JSON.stringify({}), []])).rejects.toThrow(/INVALID_HISTORY/);
  });

  it('claims every token’s history download at once and retries a failed one in the next hour', async () => {
    await db.query('select store_quotes($1,$2)', ['[]', JSON.stringify([instrument('defillama:56:native')])]);
    const claim = async (ids: string[]) => (await db.query<{ ids: string[] }>('select claim_price_backfill($1,4) ids', [ids])).rows[0].ids;
    expect(await claim(['defillama:56:native', 'unknown'])).toEqual(['defillama:56:native']);
    expect(await claim(['defillama:56:native'])).toEqual([]);
    await db.exec("update price_history_backfills set attempted_at=now()-interval '50 minutes' where instrument_id='defillama:56:native'");
    expect(await claim(['defillama:56:native'])).toEqual([]);
    await db.exec("update price_history_backfills set attempted_at=now()-interval '56 minutes' where instrument_id='defillama:56:native'");
    expect(await claim(['defillama:56:native'])).toEqual(['defillama:56:native']);
    const many = Array.from({ length: 12 }, (_, index) => `defillama:1:0x${String(index).padStart(40, '0')}`);
    await db.query('select store_quotes($1,$2)', ['[]', JSON.stringify(many.map(instrument))]);
    expect((await db.query<{ ids: string[] }>('select claim_price_backfill($1,$2) ids', [many, many.length])).rows[0].ids).toHaveLength(12);
    await db.query('select store_price_history($1,$2)', ['[]', ['defillama:56:native']]);
    await db.exec("update price_history_backfills set attempted_at=now()-interval '25 hours'");
    expect(await claim(['defillama:56:native'])).toEqual([]);
  });

  it('returns history only for instruments the owner holds at market prices', async () => {
    const own = (await db.query<{ prices: Record<string, [number, string][]> }>('select get_price_history($1,$2) prices', [A, '2026-11-14T00:00:00Z'])).rows[0].prices;
    expect(own[ETH]).toEqual([[Date.parse('2026-11-14T10:00:00Z') / 1000, '2010'], [Date.parse('2026-11-14T11:00:00Z') / 1000, '2020']]);
    await expect(db.query('select get_price_history($1,$2)', [B, '2026-11-14T00:00:00Z'])).rejects.toThrow(/PROFILE_INACTIVE/);
    await db.exec(`update positions set data=jsonb_set(data,'{closed}','true') where owner_id='${A}'`);
    expect((await db.query<{ prices: object }>('select get_price_history($1,$2) prices', [A, '2026-11-14T00:00:00Z'])).rows[0].prices).toEqual({});
    await db.exec(`reset role; set request.jwt.claim.sub = '${B}'; set request.jwt.claim.role = 'authenticated'; set role authenticated;`);
    await expect(db.query('select get_price_history($1,$2)', [A, '2026-11-14T00:00:00Z'])).rejects.toThrow(/permission denied/);
    await expect(db.query('select * from price_history')).rejects.toThrow(/permission denied/);
    await db.exec("reset role; set request.jwt.claim.role = 'service_role';");
  });
});
