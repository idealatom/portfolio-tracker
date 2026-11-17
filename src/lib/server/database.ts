import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

/** One PostgreSQL connection, or a pool of them: what `pg` and the in-memory database used in tests both offer. */
export interface SqlClient {
  query<T = Record<string, unknown>>(text: string, values?: unknown[]): Promise<{ rows: T[] }>;
}
/** A connection that also runs a whole script of statements at once. */
export interface SqlSession extends SqlClient {
  exec(script: string): Promise<unknown>;
}
/** Calls one of the database's functions by name with named arguments. Failures carry PostgreSQL's message and code. */
export type Database = <T = unknown>(name: string, params?: Record<string, unknown>) => Promise<T>;

/** Prevents two servers that start together from applying the same migration. */
const MIGRATION_LOCK = 1831772309;

/**
 * Applies the migration files that this database has not seen yet, in file name order. Each file and its ledger row
 * commit together, so an interrupted upgrade can run again. A file that changed after it was applied stops the
 * server instead of leaving the schema in an unknown state.
 */
export async function migrate(session: SqlSession, directory: string): Promise<string[]> {
  const applied: string[] = [];
  await session.query('select pg_advisory_lock($1)', [MIGRATION_LOCK]);
  try {
    await session.exec('create table if not exists public.schema_migrations (filename text primary key, checksum text not null, applied_at timestamptz not null default now())');
    const ledger = new Map((await session.query<{ filename: string; checksum: string }>('select filename, checksum from public.schema_migrations')).rows.map(row => [row.filename, row.checksum]));
    for (const filename of readdirSync(directory).filter(name => name.endsWith('.sql')).sort()) {
      const script = readFileSync(join(directory, filename), 'utf8');
      const checksum = createHash('sha256').update(script).digest('hex');
      const known = ledger.get(filename);
      if (known === checksum) continue;
      if (known) throw new Error(`Migration ${filename} changed after it was applied. Restore the original file.`);
      // Some files carry their own transaction; here every file runs in one that also records it.
      const statements = script.replace(/^\s*begin;\s*$/im, '').replace(/^\s*commit;\s*$/im, '');
      await session.exec('begin');
      try {
        await session.exec(statements);
        await session.query('insert into public.schema_migrations(filename, checksum) values($1, $2)', [filename, checksum]);
        await session.exec('commit');
      } catch (error) {
        await session.exec('rollback');
        throw new Error(`Migration ${filename} failed: ${(error as Error).message}`, { cause: error });
      }
      applied.push(filename);
    }
  } finally {
    await session.query('select pg_advisory_unlock($1)', [MIGRATION_LOCK]);
  }
  return applied;
}

type Signature = Map<string, string>;

/**
 * Calls the schema's functions as `select public.name(arg => $1::type, …)`. Argument types come from the catalog, read
 * once, so a JSON value is sent as JSON and an array as an array without each call site saying which it is.
 */
export function createDatabase(client: SqlClient): Database {
  let signatures: Promise<Map<string, Signature>> | null = null;
  const load = async () => {
    const { rows } = await client.query<{ name: string; arguments: string[] | null; types: string[] | null }>(`
      select p.proname as name, p.proargnames::text[] as arguments,
        (select array_agg(format_type(t.oid, null) order by t.position) from unnest(p.proargtypes::oid[]) with ordinality as t(oid, position)) as types
      from pg_proc p where p.pronamespace = 'public'::regnamespace`);
    return new Map(rows.map(row => [row.name, new Map((row.arguments ?? []).map((argument, index) => [argument, row.types?.[index] ?? 'text']))]));
  };
  return async <T>(name: string, params: Record<string, unknown> = {}): Promise<T> => {
    let signature = (await (signatures ??= load().catch(error => { signatures = null; throw error; }))).get(name);
    if (!signature) {
      // A function added by a migration after the first call.
      signatures = null;
      signature = (await (signatures = load())).get(name);
      if (!signature) throw new Error(`Unknown database function: ${name}`);
    }
    const keys = Object.keys(params).filter(key => params[key] !== undefined);
    const values = keys.map(key => {
      const type = signature.get(key);
      if (!type) throw new Error(`Unknown argument ${key} for database function ${name}`);
      const value = params[key];
      return (type === 'jsonb' || type === 'json') && value !== null ? JSON.stringify(value) : value;
    });
    const call = keys.map((key, index) => `${key} => $${index + 1}::${signature.get(key)}`).join(', ');
    const { rows } = await client.query<{ result: T }>(`select public.${name}(${call}) as result`, values);
    return rows[0]?.result as T;
  };
}
