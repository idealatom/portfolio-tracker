import type { PGlite } from '@electric-sql/pglite';
import { createHandler } from '../../src/lib/server/api.ts';
import type { ServerConfig } from '../../src/lib/server/types.ts';
import { createDatabase, type Database } from '../../src/lib/server/database.ts';

/** The password of the handlers under test. */
export const PASSWORD = 'correct horse battery';
/** A session cookie for requests whose stubbed database accepts any session. */
export const SESSION = { cookie: `portfolio_session=${'a'.repeat(64)}` };

/**
 * A database answered by a fetch-style stub, so one stub serves a test's database calls and its price sources: the
 * function name is the last segment of the URL and its arguments are the JSON body. A non-2xx reply is an exception
 * raised inside PostgreSQL; a stub that throws is a lost connection.
 */
export const stubDatabase = (transport: typeof fetch): Database => async <T>(name: string, params: Record<string, unknown> = {}) => {
  const response = await transport(`https://database.test/${name}`, { method: 'POST', body: JSON.stringify(params) });
  if (response.status === 204) return undefined as T;
  const value = await response.json();
  if (!response.ok) throw Object.assign(new Error(String(value?.message ?? '')), { code: value?.code ?? 'P0001' });
  return value as T;
};

/** The real database layer over the in-memory PostgreSQL. */
export const realDatabase = (db: PGlite): Database => createDatabase({ query: (text, values) => db.query(text, values) });

/** The API handler with its database and its outgoing requests answered by one stub. */
export const stubHandler = (config: ServerConfig, transport: typeof fetch) => createHandler(config, stubDatabase(transport), transport);
