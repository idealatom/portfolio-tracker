import { copyFileSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { newPosition, type PortfolioData } from '../../src/lib/domain/index.ts';
import { PGlite } from '@electric-sql/pglite';
import { expect, it } from 'vitest';
import { createDatabase, migrate, type SqlClient } from '../../src/lib/server/database.ts';

it('refuses a shared database before making any schema changes', async () => {
  const db = new PGlite();
  try {
    await db.exec('create schema auth; create table auth.marker(id int); create table public.marker(id int); alter table public.marker enable row level security');
    const run = () => migrate({ query: (text, values) => db.query(text, values), exec: sql => db.exec(sql) }, resolve('db/migrations'));
    await expect(run()).rejects.toThrow(/dedicated/i);
    expect((await db.query("select to_regclass('auth.marker') is not null as kept, relrowsecurity, to_regclass('public.schema_migrations') is null as clean from pg_class where oid='public.marker'::regclass")).rows)
      .toEqual([{ kept: true, relrowsecurity: true, clean: true }]);
    await db.exec('drop schema auth cascade; drop table public.marker; create role authenticated');
    await expect(run()).rejects.toThrow(/dedicated/i);
    await db.exec('drop role authenticated');
    await db.exec(`create table public.schema_migrations(filename text primary key, checksum text not null, applied_at timestamptz default now());
      alter table public.schema_migrations enable row level security;
      create policy marker on public.schema_migrations using (true)`);
    await expect(run()).rejects.toThrow(/empty migration ledger/i);
    expect((await db.query(`select relrowsecurity, exists(select from pg_policies where policyname='marker') as kept
      from pg_class where oid='public.schema_migrations'::regclass`)).rows).toEqual([{ relrowsecurity: true, kept: true }]);
    await db.exec('drop table public.schema_migrations');
    expect((await run()).length).toBeGreaterThan(30);
    expect(await run()).toEqual([]);
  } finally { await db.close(); }
});

it.each([false, true])('upgrades links and keeps unresolved wallet checks after a cooldown (%s)', async cooldown => {
  const db = new PGlite();
  const previous = mkdtempSync(join(tmpdir(), 'portfolio-previous-'));
  const session = { query: db.query.bind(db) as SqlClient['query'], exec: (sql: string) => db.exec(sql) };
  const owner = crypto.randomUUID(), wallet = crypto.randomUUID(), manual = crypto.randomUUID();
  try {
    const migrations = resolve('db/migrations');
    for (const file of readdirSync(migrations).filter(name => name.endsWith('.sql') && name < '20261212')) {
      copyFileSync(join(migrations, file), join(previous, file));
    }
    await migrate(session, previous);
    await db.query('insert into profiles(id) values($1)', [owner]);
    const account = { ownerId: owner, valuationMode: 'detailed', version: 1, archived: false, stale: false, detailComplete: true, totalValueUsd: null, totalObservedAt: null };
    for (const row of [
      { ...account, id: manual, name: 'Cash', source: 'manual', kind: 'bank', address: null, observationId: 'broken' },
      { ...account, id: wallet, name: 'Wallet', source: 'debank', kind: 'evm', address: '0x' + '1'.repeat(40), observationId: null }
    ]) await db.query('insert into accounts(id,owner_id,version,data) values($1,$2,1,$3)', [row.id, owner, JSON.stringify(row)]);
    const symbols = ['ETH', 'USDC'];
    const observedAt = new Date(Date.now() - 120_000).toISOString();
    for (const row of [
      newPosition({ id: crypto.randomUUID(), ownerId: owner, name: 'Cash', accountId: manual, quantity: '5', observedAt, observationId: 'broken' }),
      newPosition({ id: crypto.randomUUID(), ownerId: owner, name: 'DAI', accountId: wallet, observedAt,
        assetType: 'crypto', source: 'debank', valuationMode: 'market', instrumentId: 'dai', sourceValueUsd: '100', quantity: '100' }),
      ...symbols.map(name => newPosition({ id: crypto.randomUUID(), ownerId: owner, name, accountId: wallet, observedAt,
        assetType: 'crypto', source: 'debank', valuationMode: 'manual_total', manualTotalValue: '100', quantity: '1' }))
    ]) await db.query('insert into positions(id,owner_id,account_id,version,data) values($1,$2,$3,1,$4)', [row.id, owner, row.accountId, JSON.stringify(row)]);
    const alerts = symbols.map(symbol => ({ accountId: wallet, symbol, code: 'price_mismatch', source: 'crypto' }));
    // DAI was subsequently confirmed and is already priced by the market.
    const resolved = { ...alerts[0], symbol: 'DAI' };
    await db.query("insert into refresh_runs(owner_id,trigger,status,errors,started_at,finished_at) values($1,'cron','partial',$2,now()-interval '7 minutes',now()-interval '6 minutes')",
      [owner, JSON.stringify([resolved, ...alerts])]);
    const error = { accountId: wallet, source: 'debank', code: 'frequency' };
    if (cooldown) await db.query("insert into refresh_runs(owner_id,trigger,status,errors,started_at,finished_at) values($1,'cron','deferred',$2,now()-interval '1 minute',now())",
      [owner, JSON.stringify([error])]);

    await migrate(session, migrations);
    const rpc = createDatabase(db);
    const latest = await rpc<PortfolioData>('get_portfolio', { p_owner_id: owner, p_mode: 'latest' });
    expect(latest.accounts.find(row => row.id === manual)).toMatchObject({ observationId: null, version: 2 });
    expect(latest.positions.find(row => row.accountId === manual)).toMatchObject({ observationId: null, quantity: '5' });
    await db.query("insert into refresh_runs(owner_id,trigger,status) values($1,'cron','success')", [owner]);
    const status = await rpc<{ accountErrors: unknown[] }>('get_refresh_status', { p_owner_id: owner });
    const expected = cooldown ? [...alerts, error] : alerts;
    expect(status.accountErrors).toHaveLength(expected.length);
    expect(status.accountErrors).toEqual(expect.arrayContaining(expected));
    expect(latest.positions.find(row => row.name === 'DAI')?.priceMismatch).toBeUndefined();
    expect((await db.query('select id from refresh_runs where owner_id=$1', [owner])).rows).toHaveLength(cooldown ? 3 : 2);
  } finally {
    await db.close();
    rmSync(previous, { recursive: true });
  }
}, 30_000);
