import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

/** One PostgreSQL connection, or a pool of them: what `pg` and the in-memory database used in tests both offer. */
export interface SqlClient {
  query<T = Record<string, unknown>>(text: string, values?: unknown[]): Promise<{ rows: T[] }>;
}
/** A connection that also runs a whole script of statements at once. */
interface SqlSession extends SqlClient {
  exec(script: string): Promise<unknown>;
}
/** Calls one of the database's functions by name with named arguments. Failures carry PostgreSQL's message and code. */
export type Database = <T = unknown>(name: string, params?: Record<string, unknown>) => Promise<T>;

/** Read the working balances, their observations and no snapshots. */
export const NO_HISTORY = { p_mode: 'current' };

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
    const { rows: [schema] } = await session.query<{ ledger: boolean }>("select to_regclass('public.schema_migrations') is not null as ledger");
    const ledger = new Map<string, string>();
    if (schema.ledger) {
      const { rows } = await session.query<{ filename: string; checksum: string }>('select filename, checksum from public.schema_migrations');
      for (const row of rows) ledger.set(row.filename, row.checksum);
    }
    // Legacy setup temporarily owns auth, public policies and three cluster-wide roles.
    // Do not let its cleanup touch anything belonging to an existing installation.
    if (!ledger.has('00000000000000_legacy_roles.sql')) {
      const { rows: [existing] } = await session.query<{ occupied: boolean }>(`
        select to_regnamespace('auth') is not null
          or exists (select from pg_roles where rolname in ('anon', 'authenticated', 'service_role'))
          or exists (select from pg_class where relnamespace = 'public'::regnamespace and relkind in ('r','p','f','v','m','S'))
          or exists (select from pg_proc where pronamespace = 'public'::regnamespace) as occupied`);
      if (schema.ledger && !ledger.size) throw new Error('Found an empty migration ledger. This may be an interrupted setup. Verify who owns schema_migrations before removing it, or use a new empty database. No migrations applied.');
      if (existing.occupied || schema.ledger) throw new Error('Portfolio Tracker needs a dedicated empty database with no auth schema or legacy platform roles. No migrations applied.');
    }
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
        // A failed first migration must not leave an unidentifiable empty ledger behind.
        if (!schema.ledger && !applied.length) await session.exec('create table public.schema_migrations (filename text primary key, checksum text not null, applied_at timestamptz not null default now())');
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
 * Calls the schema's functions as `select public.name(arg => $1::type, …)`. Startup migrations run before the
 * catalog is read and cached. Argument types let callers send JSON and arrays without declaring their SQL types.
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
    const signature = (await (signatures ??= load().catch(error => { signatures = null; throw error; }))).get(name);
    if (!signature) throw new Error(`Unknown database function: ${name}`);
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
