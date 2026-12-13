import { readFileSync, readdirSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { expect, it } from 'vitest';
import { newPosition } from '../../src/lib/domain/index.ts';

it('upgrades a populated Romanson account without deleting holdings or retaining login details', async () => {
  const db = new PGlite();
  const migration = '20261212120000_ownit_connections.sql';
  const ownerId = crypto.randomUUID(), id = crypto.randomUUID(), now = new Date().toISOString();
  try {
    for (const file of readdirSync('db/migrations').filter(name => name.endsWith('.sql') && name < migration).sort()) {
      await db.exec(readFileSync('db/migrations/' + file, 'utf8'));
    }
    const account = { id, ownerId, version: 1, name: 'IPOs', kind: 'a2dao', source: 'romanson', romansonLogin: 'legacy',
      address: null, valuationMode: 'detailed', totalValueUsd: null, totalObservedAt: now, observationId: null,
      detailComplete: true, stale: false, archived: false };
    const position = { ...newPosition({ id: crypto.randomUUID(), accountId: id, ownerId, name: 'Company',
      assetType: 'equity', quantity: '14', valuationMode: 'manual_price', entryPrice: '4', manualUnitPrice: '8',
      priceObservedAt: now, observedAt: now, pool: 'legacy-1' }), source: 'romanson' };
    await db.query('insert into profiles(id) values ($1)', [ownerId]);
    await db.query('insert into accounts(id,owner_id,version,data) values ($1,$2,1,$3)', [id, ownerId, account]);
    await db.query('insert into positions(id,owner_id,account_id,version,data) values ($1,$2,$3,1,$4)', [position.id, ownerId, id, position]);
    await db.query('insert into romanson_connections(account_id,owner_id,password_ciphertext) values ($1,$2,$3)', [id, ownerId, 'old-ciphertext']);
    await db.exec(readFileSync('db/migrations/' + migration, 'utf8'));
    const updated = await db.query('select data from accounts where id=$1', [id]);
    expect(updated.rows).toEqual([{ data: { ...account, source: 'ownit', stale: true, romansonLogin: undefined } }]);
    expect(updated.rows[0]).not.toHaveProperty('data.romansonLogin');
    expect((await db.query('select data from positions where account_id=$1', [id])).rows)
      .toEqual([{ data: { ...position, source: 'ownit' } }]);
    expect((await db.query("select to_regclass('public.romanson_connections') as removed")).rows).toEqual([{ removed: null }]);
    expect((await db.query('select * from ownit_connections')).rows).toHaveLength(0);
  } finally { await db.close(); }
});
