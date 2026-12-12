import { resolve } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { expect, it } from 'vitest';
import { migrate } from '../../src/lib/server/database.ts';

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
    expect((await run()).length).toBeGreaterThan(30);
    expect(await run()).toEqual([]);
  } finally { await db.close(); }
});
