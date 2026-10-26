import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { PGlite } from '@electric-sql/pglite';

export async function openTestDatabase(userIds: string[], beforeMigration?: (db: PGlite) => Promise<void>) {
  const db = new PGlite();
  await db.exec(`create role anon; create role authenticated; create role service_role bypassrls;
    create schema auth; create table auth.users(id uuid primary key);
    create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
    create function auth.role() returns text language sql stable as $$select coalesce(nullif(current_setting('request.jwt.claim.role',true),''),nullif(current_setting('request.jwt.claims',true),'')::jsonb->>'role')$$;
    grant usage on schema auth to anon,authenticated,service_role;
    grant execute on function auth.uid(),auth.role() to anon,authenticated,service_role;`);
  for (const id of userIds) await db.query('insert into auth.users values($1)', [id]);
  await beforeMigration?.(db);
  const versions = new Set<string>();
  for (const file of readdirSync(resolve('supabase/migrations')).filter(file => file.endsWith('.sql')).sort()) {
    const version = file.split('_')[0];
    if (versions.has(version)) throw new Error(`Duplicate migration version: ${version}`);
    versions.add(version);
    await db.exec(readFileSync(resolve('supabase/migrations', file), 'utf8'));
  }
  await db.exec("set request.jwt.claim.role = 'service_role';");
  return db;
}
