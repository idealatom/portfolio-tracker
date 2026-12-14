import { resolve } from 'node:path';
import pg from 'pg';
import { createHandler, MIN_PASSWORD_LENGTH, type PortfolioHandler } from './api.ts';
import { createDatabase, migrate, type SqlClient } from './database.ts';
import { rendererFromEnv } from './renderer.ts';

/** How often the scheduled refresh runs. Each run does only what is due: hourly prices, daily wallets and snapshots. */
const SCHEDULE_MS = 5 * 60_000;
type Runtime = { handler: PortfolioHandler; pool: pg.Pool };
let started: Promise<Runtime | null> | null = null;

/** Starts the server's side of the app once: the database, its migrations, the request handler and the schedule. */
export function runtime(): Promise<Runtime | null> {
  return started ??= start();
}

/** Serves an API or MCP request, or says that this process has no database to serve it from. */
export async function serve(request: Request, clientAddress?: string): Promise<Response> {
  const server = await runtime();
  if (!server) return Response.json({ error: { code: 'NOT_CONFIGURED', message: 'This server has no database configured. Set DATABASE_URL and PORTFOLIO_PASSWORD, then restart it.' } }, { status: 503 });
  return server.handler(request, clientAddress);
}

async function start(): Promise<Runtime | null> {
  // In development the settings live in .env; a deployed server gets them from its environment.
  if (!process.env.DATABASE_URL) try { process.loadEnvFile(); } catch { /* No .env file: the environment is all there is. */ }
  const env = process.env;
  if (!env.DATABASE_URL) {
    console.warn('DATABASE_URL is not set: the API is off and only the local demo works.');
    return null;
  }
  const password = env.PORTFOLIO_PASSWORD ?? '';
  if (password.length < MIN_PASSWORD_LENGTH) throw new Error(`Set PORTFOLIO_PASSWORD to a password of at least ${MIN_PASSWORD_LENGTH} characters.`);
  const renderer = rendererFromEnv(env);
  console.log(renderer ? `DeBank wallets sync through ${renderer.name === 'chrome' ? 'this server\'s own Chrome' : 'Cloudflare Browser Rendering'}.` : 'No browser is configured, so DeBank wallets do not sync.');
  // Bound connection acquisition as well as the readiness query within Docker's three-second probe.
  const pool = new pg.Pool({ connectionString: env.DATABASE_URL, max: 10, connectionTimeoutMillis: 2_000 });
  // An idle connection that drops is replaced by the pool; without a listener the error would stop the process.
  pool.on('error', error => console.error('Database connection lost', error.message));
  const session = await connect(pool);
  try {
    const applied = await migrate({ query: session.query.bind(session) as SqlClient['query'], exec: script => session.query(script) }, resolve(env.MIGRATIONS_DIR ?? 'db/migrations'));
    if (applied.length) console.log(`Applied ${applied.length} database migration${applied.length === 1 ? '' : 's'}.`);
  } finally { session.release(); }
  const handler = createHandler({
    password,
    renderer,
    bitcoinEsploraUrl: env.BITCOIN_ESPLORA_URL
  }, createDatabase({ query: pool.query.bind(pool) as SqlClient['query'] }));
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try { await handler.cron(); }
    catch (error) { console.error('Scheduled refresh failed', error instanceof Error ? error.message : error); }
    finally { running = false; }
  };
  // Separate from refresh leases: a slow explorer cannot postpone the price schedule.
  setInterval(() => handler.work().catch(() => console.error('Wallet history worker failed')), 5000).unref();
  setTimeout(tick, 15_000).unref();
  setInterval(tick, SCHEDULE_MS).unref();
  return { handler, pool };
}

/** The database container may still be starting when this process does. */
async function connect(pool: pg.Pool) {
  for (let attempt = 1; ; attempt++) {
    try { return await pool.connect(); }
    catch (error) {
      if (attempt >= 30) throw new Error(`Could not connect to the database: ${(error as Error).message}`, { cause: error });
      await new Promise(done => setTimeout(done, 1000));
    }
  }
}
