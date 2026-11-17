import { resolve } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { migrate } from '../../src/lib/server/database.ts';

/** An in-memory PostgreSQL with every migration applied by the server's own runner, holding one portfolio per owner ID. */
export async function openTestDatabase(ownerIds: string[]) {
  const db = new PGlite();
  await migrate({ query: (text, values) => db.query(text, values), exec: script => db.exec(script) }, resolve('db/migrations'));
  await db.query('delete from profiles');
  for (const id of ownerIds) await db.query('insert into profiles(id) values($1)', [id]);
  return db;
}
