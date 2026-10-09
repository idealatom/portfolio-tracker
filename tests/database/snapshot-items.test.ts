import type { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openTestDatabase } from './harness.ts';

const A = '00000000-0000-4000-8000-000000000001';
const B = '00000000-0000-4000-8000-000000000002';
const INACTIVE = '00000000-0000-4000-8000-000000000003';
const FIRST = '00000000-0000-4000-8000-000000000011';
const SECOND = '00000000-0000-4000-8000-000000000012';
const FOREIGN = '00000000-0000-4000-8000-000000000013';
let db: PGlite;
type Detail = { snapshotId: string; item: { key: string; valueUsd: string } };

const load = async (owner: string, ids: (string | null)[] | null) =>
  (await db.query<{ value: Detail[] }>('select get_snapshot_items($1,$2::uuid[]) value', [owner, ids])).rows[0].value;

describe('bounded immutable snapshot detail reads', () => {
  beforeAll(async () => {
    db = await openTestDatabase([A, B, INACTIVE]);
    await db.query('insert into profiles(id,activated) values($1,true),($2,true)', [A, B]);
    for (const [id, owner] of [[FIRST, A], [SECOND, A], [FOREIGN, B]]) {
      const data = { id, ownerId: owner, valueUsd: '12.1234567890123456789', quality: 'complete', reason: 'manual' };
      await db.query('insert into snapshots(id,owner_id,timestamp,idempotency_key,data) values($1::uuid,$2,$3,$1::text,$4)', [id, owner, '2026-10-09T00:00:00Z', JSON.stringify(data)]);
      await db.query('insert into snapshot_items(owner_id,snapshot_id,item_key,data) values($1,$2,$3,$4)', [owner, id, 'holding', JSON.stringify({ key: 'holding', valueUsd: data.valueUsd })]);
    }
  }, 20_000);
  afterAll(async () => { await db?.close(); });

  it('retrieves separate snapshot IDs at the same timestamp without duplicate details', async () => {
    const rows = await load(A, [FIRST, SECOND, FIRST]);
    expect(rows.map(row => row.snapshotId)).toEqual([FIRST, SECOND]);
    expect(rows.every(row => row.item.valueUsd === '12.1234567890123456789')).toBe(true);
    expect(await load(A, [SECOND])).toEqual([{ snapshotId: SECOND, item: { key: 'holding', valueUsd: '12.1234567890123456789' } }]);
  });

  it('filters foreign IDs and denies an inactive portfolio', async () => {
    expect(await load(A, [FIRST, FOREIGN])).toHaveLength(1);
    expect(await load(B, [FIRST, SECOND])).toEqual([]);
    expect((await load(B, [FOREIGN]))[0].snapshotId).toBe(FOREIGN);
    await expect(load(INACTIVE, [])).rejects.toThrow(/PROFILE_INACTIVE/);
  });

  it('accepts an empty batch and rejects invalid or oversized batches before deduplication', async () => {
    expect(await load(A, [])).toEqual([]);
    expect(await load(A, Array.from({ length: 20 }, () => FIRST))).toHaveLength(1);
    await expect(load(A, Array.from({ length: 21 }, () => FIRST))).rejects.toThrow(/INVALID_SNAPSHOT_IDS/);
    await expect(load(A, null)).rejects.toThrow(/INVALID_SNAPSHOT_IDS/);
    await expect(load(A, [FIRST, null])).rejects.toThrow(/INVALID_SNAPSHOT_IDS/);
    await expect(db.query('select get_snapshot_items($1,array[array[$2::uuid]])', [A, FIRST])).rejects.toThrow(/INVALID_SNAPSHOT_IDS/);
  });

  it('returns more than 1,000 details inside one scalar result', async () => {
    await db.exec('begin;');
    try {
      await db.query(`insert into snapshot_items(owner_id,snapshot_id,item_key,data)
        select $1,$2,'extra-'||i,jsonb_build_object('key','extra-'||i,'valueUsd','1')
        from generate_series(1,1100) i`, [A, FIRST]);
      const result = await db.query<{ value: Detail[] }>('select get_snapshot_items($1,$2::uuid[]) value', [A, [FIRST]]);
      expect(result.rows).toHaveLength(1);
      expect(result.rows[0].value).toHaveLength(1101);
      expect(result.rows[0].value.every(row => row.snapshotId === FIRST)).toBe(true);
    } finally {
      await db.exec('rollback;');
    }
  });

  it('denies direct authenticated and anonymous RPC execution', async () => {
    for (const role of ['authenticated', 'anon']) {
      await db.exec(`set role ${role};`);
      await expect(load(A, [FIRST])).rejects.toThrow(/permission denied/);
      await db.exec('reset role;');
    }
  });
});
