import { createSnapshot, exportPortfolioJson, remapImport, positionsToCsv, previewImport, validateImport, parsePositionCsv } from '../domain/index.ts';
import { hash, timingSafeEqual } from 'node:crypto';
import { parseBinanceCredentials, verifyBinanceCredentials, withBinanceBackoff } from './binance.ts';
import { refreshProblemMessage } from '../shared/refresh-errors.ts';
import type { Account, PortfolioData, Quote, ValuedItem } from '../domain/types.ts';
import { applyMutation, RequestError } from '../shared/operations.ts';
import { runRefresh } from './refresh.ts';
import { readBoundedText } from './http.ts';
import { NO_HISTORY, type Database } from './database.ts';
import type { PageRenderer } from './renderer.ts';
import { fetchStock, searchStocks, stockQuoteForPortfolio } from './stocks.ts';
import { SourceError } from './sources.ts';
import { AGENT_INSTRUCTIONS, portfolioTools, WRITE_TOOLS, type AgentAccess, type AgentBackend } from './agent-tools.ts';
import { handleMcp, mcpPreflight, mcpResponse } from './mcp.ts';

export interface ServerConfig {
  /** The one password that opens this instance's portfolio in a browser. */
  password: string;
  /** The browser that reads wallet pages from DeBank. Without one, wallets are confirmed by hand. */
  renderer?: PageRenderer | null;
  bitcoinEsploraUrl?: string;
}

export type Rpc = Database;
export type StoredPortfolio = PortfolioData & { version: number };
/** Who is calling: the signed-in web app, or the owner's AI agent holding a personal access token. */
type Caller = { kind: 'session' } | { kind: 'agent'; access: AgentAccess };
/** The server's request handler, plus the scheduled refresh that the process runs on a timer. */
export type PortfolioHandler = ((request: Request, clientAddress?: string) => Promise<Response>) & { cron(): Promise<Record<string, unknown>> };

export const MIN_PASSWORD_LENGTH = 12;
export const SESSION_COOKIE = 'portfolio_session';
const SESSION_SECONDS = 90 * 86_400;
/** Wrong passwords allowed in a row before sign-in pauses; each further one doubles the pause, up to 15 minutes. */
const FREE_ATTEMPTS = 5;

/** Actions an agent token may run; managing tokens, sessions and restores stays with the signed-in app. */
const agentReads = new Set(['read', 'search_stocks', 'export_csv', 'export_json', 'preview_csv']);
const agentWrites = new Set(['stock_quote', 'refresh', 'save_account', 'archive_account', 'delete_account', 'save_position', 'close_position', 'confirm_position', 'save_settings', 'import_csv']);
/** `…/mcp`, optionally followed by the access token for clients that accept only a URL. */
const MCP_PATH = /\/mcp(?:\/([^/]+))?\/?$/;
const AGENT_TOKEN = /^ptk_[\da-f]{64}$/;
const UUID = /^[\da-f]{8}(-[\da-f]{4}){3}-[\da-f]{12}$/i;
const hex = (bytes: Uint8Array) => Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
const sha256 = async (value: string) => hex(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value))));

const stockFailures: Record<string, [number, string]> = {
  stock_invalid_query: [400, 'Use a company name or ticker of at most 100 characters.'],
  stock_invalid_symbol: [400, 'Choose a supported stock ticker.'],
  stock_not_found: [404, 'This stock is unavailable from the price provider.'],
  stock_unsupported_currency: [422, 'This stock uses an unsupported quote currency.'],
  stock_identity_changed: [409, 'The stock listing metadata changed. Your existing instrument and price have been retained.'],
  stock_rate_limited: [429, 'The stock price provider is busy. Try again later.']
};
/** A short code that ties an error the user reports to its entry in the function's logs. */
const failureReference = () => crypto.randomUUID().slice(0, 8);
/** Agent wording for errors whose app message tells a person to reload or use a screen. */
const agentMessages: Record<string, string> = {
  VERSION_CONFLICT: 'The portfolio changed while this tool ran. Call get_portfolio for the latest state and try again.'
};
const sourceFailure = (error: SourceError): [number, string] => {
  if (error.code.startsWith('binance_')) {
    const status = error.code === 'binance_rate_limited' ? 429 : ['binance_auth', 'binance_read_only_required'].includes(error.code) ? 422 : 503;
    return [status, refreshProblemMessage({ source: 'binance', code: error.code })];
  }
  return stockFailures[error.code] ?? [503, 'Stock prices are temporarily unavailable. Existing prices have been retained.'];
};

export function createHandler(config: ServerConfig, database: Database, transport: typeof fetch = fetch): PortfolioHandler {
  if (config.password.length < MIN_PASSWORD_LENGTH) throw new Error(`The password must have at least ${MIN_PASSWORD_LENGTH} characters.`);
  const maxBytes = 64 * 1024 * 1024;
  const rpc: Rpc = async <T>(name: string, params: Record<string, unknown> = {}): Promise<T> => {
    try { return await database<T>(name, params); }
    catch (error) {
      const value = error as { message?: unknown; code?: unknown };
      // PostgreSQL names what it refused with a five-character code. Anything else, a lost connection included, says
      // nothing about whether the call took effect, so it is reported as a server failure.
      if (typeof value?.code !== 'string' || !/^[\dA-Z]{5}$/.test(value.code)) throw error;
      const message = String(value.message ?? '');
      const messages: Record<string, string> = {
        VERSION_CONFLICT: 'Your portfolio changed on another device. Reload and try again.',
        PORTFOLIO_NOT_EMPTY: 'A backup can only be restored into an empty portfolio.',
        FORBIDDEN: 'This operation is not permitted.',
        NOT_FOUND: 'Record not found.',
        IDEMPOTENCY_CONFLICT: 'This request ID was already used for another operation.',
        TOKEN_LIMIT_REACHED: 'You can keep up to 10 access tokens. Revoke one first.',
        INVALID_TIMEZONE: 'Choose a valid IANA time zone, such as "Europe/Berlin".',
        POSITION_LIMIT_REACHED: 'A portfolio supports up to 200 current manual positions. Close one first.',
        ACCOUNT_SYNCING: 'This wallet is syncing with DeBank right now. Try again in a minute.'
      };
      const statuses: Record<string, number> = { FORBIDDEN: 403, POSITION_LIMIT_REACHED: 422 };
      const code = Object.keys(messages).find((code) => message.includes(code));
      if (code) throw new RequestError(code, messages[code], statuses[code] ?? 409);
      // An archived or deleted-then-restored account keeps its address: the unique index names the column.
      if (value?.code === '23505' && message.includes('normalized_address')) throw new RequestError('ADDRESS_EXISTS', 'This wallet address is already in your portfolio, possibly as an archived account. Restore or delete that account instead.', 409);
      if (value?.code === '23505' && message.includes('accounts_owner_bitcoin_xpub')) throw new RequestError('ADDRESS_EXISTS', 'This Bitcoin wallet is already tracked. Restore or delete it if archived.', 409);
      if (value.code === '23505' && message.includes('accounts_owner_binance_uid')) {
        throw new RequestError('BINANCE_ALREADY_CONNECTED', 'This Binance account is already connected in this portfolio, possibly in an archived account.', 409);
      }
      const reference = failureReference();
      console.error('Database call failed', reference, name, value?.code, message);
      throw new RequestError('DATABASE_ERROR', `The database refused this request, so nothing was changed by it. Try again; if it happens again, report reference ${reference}.`, 503);
    }
  };
  /** Whether wallets sync with DeBank on this server, and how many may. */
  const debank = config.renderer ? { walletLimit: config.renderer.walletLimit } : null;
  const state = (ownerId: string, range: Record<string, unknown> = {}) => rpc<StoredPortfolio>('get_portfolio', { p_owner_id: ownerId, ...range });
  /** The portfolio with the snapshots in `range` and the latest refresh, read in parallel. */
  const envelope = async (ownerId: string, range: Record<string, unknown>) => {
    const [stored, refresh] = await Promise.all([state(ownerId, range), rpc<Record<string, unknown> | null>('get_refresh_status', { p_owner_id: ownerId })]);
    const { version, ...data } = stored;
    return { state: data, version, profile: { id: ownerId }, refresh };
  };
  /**
   * What the app shows now: the portfolio without snapshots, since every chart loads its own range, and the two facts
   * about saved history the app needs before it does. The tag identifies everything but the refresh status, so a
   * poll that already has it gets a reply of a few bytes instead.
   */
  const appState = async (ownerId: string) => {
    const [{ refresh, ...body }, history] = await Promise.all([envelope(ownerId, NO_HISTORY), rpc<{ snapshots: boolean; holdings: boolean }>('get_history_status', { p_owner_id: ownerId })]);
    const reply = { ...body, history, debank };
    return { ...reply, refresh, tag: await sha256(JSON.stringify(reply)) };
  };

  /** Runs one portfolio action for an authenticated caller and returns the response body. */
  const execute = async (ownerId: string, input: Record<string, unknown>, caller: Caller): Promise<any> => {
    const action = input.action as string;
    // Neither the app nor an agent needs history in the reply to a change: the app's charts reload their own range.
    const updated = () => caller.kind === 'agent' ? envelope(ownerId, NO_HISTORY) : appState(ownerId);
    if (caller.kind === 'agent' && !(agentReads.has(action) || (caller.access === 'write' && agentWrites.has(action))))
      throw new RequestError('FORBIDDEN', agentWrites.has(action) ? 'This access token is read-only. Create a token with edit access in Settings → AI agents.' : 'This operation is only available in the web app.', 403);
    if (input.binanceCredentials !== undefined && (caller.kind !== 'session' || action !== 'save_account')) {
      throw new RequestError('FORBIDDEN', 'Manage Binance keys from the account form in the web app.', 403);
    }
    if (action === 'list_agent_tokens') return { tokens: await rpc('list_agent_tokens', { p_owner_id: ownerId }) };
    if (action === 'create_agent_token') {
      if (typeof input.name !== 'string' || !input.name.trim() || input.name.trim().length > 80) throw new RequestError('INVALID_REQUEST', 'Name the token in up to 80 characters.');
      if (input.access !== 'read' && input.access !== 'write') throw new RequestError('INVALID_REQUEST', 'Choose read-only or full access.');
      const secret = `ptk_${hex(crypto.getRandomValues(new Uint8Array(32)))}`;
      const token = await rpc('create_agent_token', { p_owner_id: ownerId, p_name: input.name.trim(), p_access: input.access, p_token_hash: await sha256(secret), p_token_hint: secret.slice(-4) });
      return { token, secret, tokens: await rpc('list_agent_tokens', { p_owner_id: ownerId }) };
    }
    if (action === 'revoke_agent_token') {
      if (typeof input.id !== 'string' || !UUID.test(input.id)) throw new RequestError('INVALID_REQUEST', 'Invalid token ID.');
      await rpc('revoke_agent_token', { p_owner_id: ownerId, p_token_id: input.id });
      return { tokens: await rpc('list_agent_tokens', { p_owner_id: ownerId }) };
    }
    if (action === 'search_stocks') {
      if (typeof input.query !== 'string') throw new RequestError('INVALID_REQUEST', 'Enter a company name or ticker.');
      return { stocks: await searchStocks(input.query, transport) };
    }
    if (action === 'stock_quote') {
      if (typeof input.symbol !== 'string') throw new RequestError('INVALID_REQUEST', 'Choose a stock ticker.');
      const fetched = await fetchStock(input.symbol, transport);
      const result = stockQuoteForPortfolio(fetched, await state(ownerId, NO_HISTORY));
      if (result.quote === fetched.quote) await rpc('store_quotes', { p_quotes: [result.quote], p_instruments: [result.instrument] });
      return result;
    }
    if (action === 'read') {
      const range: Record<string, unknown> = {};
      for (const [field, parameter] of [['from', 'p_history_from'], ['to', 'p_history_to']]) {
        if (input[field] === undefined) continue;
        if (typeof input[field] !== 'string' || !/^\d{4}-\d{2}-\d{2}(?:T.*Z)?$/.test(input[field] as string) || !Number.isFinite(Date.parse(input[field] as string))) throw new RequestError('INVALID_REQUEST', 'Use an ISO date for the history range.');
        range[parameter] = new Date(input[field] as string).toISOString();
      }
      if (range.p_history_from && range.p_history_to && (range.p_history_from as string) > (range.p_history_to as string)) throw new RequestError('INVALID_REQUEST', 'The history end must be after its start.');
      if (input.historyDetails === true) range.p_history_details = true;
      if (Object.keys(range).length) return await envelope(ownerId, range);
      if (caller.kind === 'agent') return await envelope(ownerId, NO_HISTORY);
      // The app's start and its polls: a poll that already has this state gets only the refresh status.
      const reply = await appState(ownerId);
      return typeof input.known === 'string' && input.known === reply.tag ? { unchanged: true, refresh: reply.refresh } : reply;
    }
    if (action === 'position_history') {
      // The change column's history: daily detailed snapshots with trimmed items, and market prices, in one reply.
      if (typeof input.from !== 'string' || !/^\d{4}-\d{2}-\d{2}(?:T.*Z)?$/.test(input.from) || !Number.isFinite(Date.parse(input.from))) throw new RequestError('INVALID_REQUEST', 'Use an ISO date for the history start.');
      const range = { p_owner_id: ownerId, p_from: new Date(input.from).toISOString() };
      const [snapshots, prices] = await Promise.all([rpc('get_position_history', range), rpc('get_price_history', range)]);
      return { snapshots, prices };
    }
    if (action === 'system_status') return { status: { ...await rpc<Record<string, unknown>>('get_system_status'), renderer: config.renderer ? { name: config.renderer.name, dailyLimitSeconds: config.renderer.dailyLimitSeconds } : null } };
    if (action === 'refresh') {
      if (input.accountId !== undefined && typeof input.accountId !== 'string') throw new RequestError('INVALID_REQUEST', 'Invalid account ID.');
      if (input.trigger !== undefined && input.trigger !== 'manual' && input.trigger !== 'open') throw new RequestError('INVALID_REQUEST', 'Invalid refresh trigger.');
      const refresh = await runRefresh(ownerId, input.trigger === 'open' ? 'open' : 'manual', { accountId: input.accountId as string | undefined }, rpc, config, transport);
      const response = await updated();
      return { ...response, refresh: { ...response.refresh, ...refresh, errors: refresh.errors ?? [] } };
    }
    if (action === 'export_csv') {
      const data = await state(ownerId, NO_HISTORY);
      return { csv: positionsToCsv(data) };
    }
    if (action === 'export_json') {
      const data = await state(ownerId, { p_history_from: null, p_history_to: null, p_history_details: false });
      const detailed = data.snapshots.filter((snapshot) => snapshot.detailed);
      const encoder = new TextEncoder();
      let bytes = encoder.encode(JSON.stringify(data)).byteLength;
      // Immutable snapshot IDs keep equal timestamps and concurrent new snapshots unambiguous.
      for (let offset = 0; offset < detailed.length; offset += 20) {
        const batch = new Map(detailed.slice(offset, offset + 20).map((snapshot) => [snapshot.id, snapshot]));
        const rows = await rpc<{ snapshotId: string; item: ValuedItem }[]>('get_snapshot_items', { p_owner_id: ownerId, p_snapshot_ids: [...batch.keys()] });
        for (const row of rows) {
          const snapshot = batch.get(row.snapshotId);
          if (!snapshot) throw new RequestError('DATABASE_ERROR', 'The database returned unexpected snapshot history.', 503);
          bytes += encoder.encode(JSON.stringify(row.item)).byteLength + (snapshot.items.length ? 1 : 0);
          if (bytes > maxBytes) throw new RequestError('EXPORT_TOO_LARGE', 'This backup exceeds the 64 MiB export limit.', 413);
          snapshot.items.push(row.item);
        }
      }
      const backup = exportPortfolioJson(data, ownerId);
      // Reserve the restore envelope, including a 128-character key and a 16-digit version.
      if (encoder.encode(backup).byteLength > maxBytes - 256) throw new RequestError('EXPORT_TOO_LARGE', 'This backup exceeds the 64 MiB restore request limit.', 413);
      return { backup };
    }
    if (action === 'preview_csv') {
      if (typeof input.csv !== 'string') throw new RequestError('INVALID_REQUEST', 'CSV text is required.');
      if (input.timezone !== undefined && typeof input.timezone !== 'string') throw new RequestError('INVALID_REQUEST', 'Invalid time zone.');
      return { preview: parsePositionCsv(input.csv, await state(ownerId, NO_HISTORY), input.timezone as string | undefined) };
    }
    if (action === 'preview_import') return { preview: { ...previewImport(input.backup), canRestore: await rpc<boolean>('can_restore_portfolio', { p_owner_id: ownerId }) } };
    if (action === 'import_json') {
      const { data: backup, issues } = validateImport(input.backup);
      if (!backup) throw new RequestError('INVALID_DATA', issues[0]?.message ?? 'Invalid backup.', 422);
      await commitAction(input, ownerId, async (current) => {
        const restored = remapImport(backup, ownerId, () => crypto.randomUUID(), current.instruments);
        if (!restored.snapshots.length) restored.snapshots.push(createSnapshot({ ...restored, quotes: current.quotes }, { id: crypto.randomUUID(), ownerId, timestamp: new Date().toISOString(), reason: 'import', idempotencyKey: input.idempotencyKey as string, detailed: true }));
        return rpc('restore_portfolio', { p_owner_id: ownerId, p_expected_version: input.expectedVersion, p_idempotency_key: input.idempotencyKey, p_data: restored });
      });
      return await updated();
    }
    if (!['save_account', 'archive_account', 'delete_account', 'save_position', 'close_position', 'confirm_position', 'save_observation', 'save_settings', 'import_csv'].includes(action)) throw new RequestError('INVALID_REQUEST', 'Unknown operation.');
    await commitAction(input, ownerId, async (current) => {
      const now = new Date().toISOString();
      const updated = applyMutation(current, action, input, ownerId, now, debank);
      if (action === 'save_position' || action === 'import_csv') {
        const instrumentIds = [...new Set(updated.state.positions.filter(position => position.valuationMode === 'market' && position.instrumentId && !position.closed && !updated.state.quotes.some(quote => quote.instrumentId === position.instrumentId)).map(position => position.instrumentId!))];
        if (instrumentIds.length) updated.state.quotes.push(...await rpc<Quote[]>('get_instrument_quotes', { p_instrument_ids: instrumentIds }));
      }
      const snapshot = createSnapshot(updated.state, { id: crypto.randomUUID(), ownerId, timestamp: now, reason: updated.reason, idempotencyKey: input.idempotencyKey as string, previous: current.snapshots.at(-1), detailed: false });
      // The commit stores accounts, positions and settings; history is added only as p_snapshot.
      if (action === 'delete_account') {
        await rpc('delete_account', { p_owner_id: ownerId, p_expected_version: input.expectedVersion, p_idempotency_key: input.idempotencyKey, p_account_id: input.id, p_state: { ...updated.state, snapshots: [] }, p_snapshot: snapshot });
        return;
      }
      const args = { p_owner_id: ownerId, p_expected_version: input.expectedVersion, p_idempotency_key: input.idempotencyKey,
        p_state: { ...updated.state, snapshots: [] }, p_snapshot: snapshot };
      if (action === 'save_account') {
        const incoming = input.account as Account;
        if (['apiKey', 'secret', 'binanceCredentials'].some(field => Object.hasOwn(incoming, field))) {
          throw new RequestError('INVALID_DATA', 'Provide Binance keys separately from account details.', 422);
        }
        const account = updated.state.accounts.find(row => row.id === incoming.id)!;
        if (input.binanceCredentials !== undefined) {
          const credentials = parseBinanceCredentials(input.binanceCredentials);
          if (account.source !== 'binance' || !credentials) {
            throw new RequestError('INVALID_DATA', 'Enter both the Binance HMAC API key and secret for this account.', 422);
          }
          const uid = await withBinanceBackoff(rpc, () => verifyBinanceCredentials(credentials, transport));
          if (account.binanceUid && account.binanceUid !== uid) {
            throw new RequestError('BINANCE_ACCOUNT_MISMATCH', 'These keys belong to a different Binance account. Add a separate exchange account to connect it.', 409);
          }
          account.binanceUid = uid;
          await rpc('save_binance_account', { ...args, p_account_id: account.id, p_credentials: credentials });
          return;
        }
        if (account.source === 'binance' && !current.accounts.some(row => row.id === account.id && row.source === 'binance')) {
          throw new RequestError('INVALID_DATA', 'Enter the read-only Binance API key and secret to enable sync.', 422);
        }
      }
      await rpc('commit_portfolio', { ...args, p_action: action, p_observations: updated.state.observations.filter((row) => !current.observations.some((old) => old.id === row.id)) });
    });
    return await updated();
  };

  /** The message an agent reads: what went wrong and what to do next, since it cannot reload a page. */
  const describeError = (error: unknown) => {
    if (error instanceof RequestError) return agentMessages[error.code] ?? error.message;
    if (error instanceof SourceError) return sourceFailure(error)[1];
    const reference = failureReference();
    console.error('Agent tool failed', reference, error);
    return `Something went wrong on the server (reference ${reference}). Call get_portfolio to see what was saved before trying again; if it keeps happening, tell the user this reference.`;
  };

  /** The MCP endpoint: a personal access token identifies the owner, and tools run the same actions as the app. */
  const serveMcp = async (request: Request, pathToken: string | undefined): Promise<Response> => {
    const preflight = mcpPreflight(request);
    if (preflight) return preflight;
    const unauthorized = (message: string) => mcpResponse(401, { jsonrpc: '2.0', id: null, error: { code: -32000, message } }, { 'www-authenticate': 'Bearer realm="portfolio-tracker"' });
    try {
      const bearer = /^Bearer\s+(\S+)$/i.exec(request.headers.get('authorization') ?? '')?.[1];
      const token = [bearer, pathToken].find((value) => value !== undefined && AGENT_TOKEN.test(value));
      if (!token) return unauthorized('Connect with a personal access token from Settings → AI agents.');
      const grant = await rpc<{ id: string; ownerId: string; access: AgentAccess } | null>('resolve_agent_token', { p_token_hash: await sha256(token) });
      if (!grant) return unauthorized('This access token is invalid or was revoked. Create a new one in Settings → AI agents and update the connection.');
      const caller: Caller = { kind: 'agent', access: grant.access };
      const backend: AgentBackend = {
        portfolio: async (history) => {
          const { version, ...data } = await state(grant.ownerId, history ? { p_history_from: history.from, p_history_to: history.to } : NO_HISTORY);
          return { state: data, version };
        },
        call: (input) => execute(grant.ownerId, input, caller)
      };
      return await handleMcp(request, { info: { name: 'portfolio-tracker', title: 'Portfolio tracker', version: '1.0.0' }, instructions: AGENT_INSTRUCTIONS, tools: portfolioTools(backend, grant.access), describeError,
        unavailable: (name) => grant.access === 'read' && WRITE_TOOLS.includes(name) ? 'This access token is read-only. Create a token with edit access in Settings → AI agents.' : undefined });
    } catch (error) {
      return mcpResponse(error instanceof RequestError ? error.status : 503, { jsonrpc: '2.0', id: null, error: { code: -32000, message: describeError(error) } });
    }
  };

  /** A session is found by a hash of its cookie token and the password, so a new password ends every session. */
  const sessionHash = (token: string) => sha256(`${token}:${config.password}`);
  const sessionToken = (request: Request) => new RegExp(`(?:^|;\\s*)${SESSION_COOKIE}=([\\da-f]{64})(?:;|$)`).exec(request.headers.get('cookie') ?? '')?.[1];
  const sessionCookie = (request: Request, token: string | null) =>
    `${SESSION_COOKIE}=${token ?? ''}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${token ? SESSION_SECONDS : 0}${new URL(request.url).protocol === 'https:' ? '; Secure' : ''}`;
  const passwordDigest = hash('sha256', config.password, 'buffer');
  const failures = new Map<string, { count: number; time: number }>();

  const handle = async (request: Request, clientAddress = 'unknown'): Promise<Response> => {
    const mcp = MCP_PATH.exec(new URL(request.url).pathname);
    if (mcp) return serveMcp(request, mcp[1]);
    const headers = { 'content-type': 'application/json', 'cache-control': 'no-store' };
    const reply = (body: unknown, status = 200, extra: Record<string, string> = {}) => Response.json(body, { status, headers: { ...headers, ...extra } });
    try {
      // The session cookie is same-site only; a browser request from another origin is refused outright.
      const origin = request.headers.get('origin');
      if (origin && origin !== new URL(request.url).origin) throw new RequestError('FORBIDDEN', 'This origin is not allowed.', 403);
      if (request.method !== 'POST') throw new RequestError('METHOD_NOT_ALLOWED', 'Use POST for this endpoint.', 405);
      // An agent that calls the app's endpoint instead of the MCP one would otherwise read that it is signed out.
      if (/^Bearer ptk_/.test(request.headers.get('authorization') ?? '')) throw new RequestError('UNAUTHORIZED', 'Access tokens work only with the MCP endpoint: connect your agent to this server\'s /mcp URL.', 401);
      const token = sessionToken(request);
      const tokenHash = token && await sessionHash(token);
      const resolveSession = () => tokenHash ? rpc<{ ownerId: string } | null>('resolve_session', { p_token_hash: tokenHash }) : null;
      const smallBody = 8192;
      const length = request.headers.get('content-length');
      // A larger or streaming upload needs a session before it can use the full body limit.
      const allowLargeBody = (length === null || Number(length) > smallBody) && await resolveSession();
      let input: Record<string, unknown>;
      try { input = JSON.parse(await readBoundedText(request, allowLargeBody ? maxBytes : smallBody)); }
      catch { throw new RequestError('INVALID_REQUEST', `Provide a JSON object no larger than ${allowLargeBody ? '64 MiB' : '8 KiB'}.`); }
      if (!input || typeof input !== 'object' || Array.isArray(input) || typeof input.action !== 'string' || 'ownerId' in input || 'owner_id' in input) throw new RequestError('INVALID_REQUEST', 'Invalid request.');
      if (input.action === 'sign_in') {
        const now = Date.now();
        // The map is in last-failure order. Discard inactive addresses before enforcing the size cap.
        for (const [address, entry] of failures) {
          if (now - entry.time < 60 * 60_000) break;
          failures.delete(address);
        }
        const previous = failures.get(clientAddress);
        const count = previous?.count ?? 0;
        const pause = count < FREE_ATTEMPTS ? 0 : Math.min(15 * 60_000, 30_000 * 2 ** (count - FREE_ATTEMPTS));
        const wait = Math.ceil(((previous?.time ?? 0) + pause - now) / 1000);
        if (wait > 0) return reply({ error: { code: 'TOO_MANY_ATTEMPTS', message: `Too many wrong passwords. Try again in ${wait} seconds.` } }, 429, { 'retry-after': String(wait) });
        // Check and record the result synchronously so simultaneous sign-ins see the same backoff.
        failures.delete(clientAddress);
        if (typeof input.password !== 'string' || input.password.length > 1024 || !timingSafeEqual(hash('sha256', input.password, 'buffer'), passwordDigest)) {
          failures.set(clientAddress, { count: count + 1, time: now });
          if (failures.size > 4096) failures.delete(failures.keys().next().value!);
          throw new RequestError('WRONG_PASSWORD', 'Wrong password.', 401);
        }
        const token = hex(crypto.getRandomValues(new Uint8Array(32)));
        const session = await rpc<{ ownerId: string }>('create_session', { p_token_hash: await sessionHash(token) });
        return reply(await appState(session.ownerId), 200, { 'set-cookie': sessionCookie(request, token) });
      }
      // Other devices can end this session while the request body is still arriving.
      const session = await resolveSession();
      if (input.action === 'sign_out') {
        if (session) await rpc('end_session', { p_token_hash: tokenHash });
        return reply({ signedOut: true }, 200, session ? { 'set-cookie': sessionCookie(request, null) } : {});
      }
      if (!session) throw new RequestError('UNAUTHORIZED', 'Sign in to continue.', 401);
      if (input.action === 'sign_out_everywhere') {
        await rpc('end_all_sessions');
        return reply({ signedOut: true }, 200, { 'set-cookie': sessionCookie(request, null) });
      }
      return reply(await execute(session.ownerId, input, { kind: 'session' }));
    } catch (error) {
      if (error instanceof RequestError) return reply({ error: { code: error.code, message: error.message } }, error.status);
      if (error instanceof SourceError) {
        const [status, message] = sourceFailure(error);
        return reply({ error: { code: error.code, message, retryAfter: error.retryAfter } }, status);
      }
      const reference = failureReference();
      console.error('Request failed', reference, error);
      return reply({ error: { code: 'SERVICE_UNAVAILABLE', message: `Something went wrong on the server (reference ${reference}). Reload to see what was saved before trying again.` } }, 503);
    }
  };

  /** The scheduled refresh: prices, wallets and the daily snapshot, whichever are due. */
  const cron = async (): Promise<Record<string, unknown>> => {
    const owners = await rpc<{ ownerId: string; dailyDue: boolean }[]>('due_users', { p_limit: 1 });
    return owners.length ? await runRefresh(owners[0].ownerId, 'cron', { dailyDue: owners[0].dailyDue }, rpc, config, transport) : { status: 'idle' };
  };
  return Object.assign(handle, { cron });

  async function commitAction(input: Record<string, unknown>, ownerId: string, commit: (current: StoredPortfolio) => Promise<unknown>) {
    if (typeof input.idempotencyKey !== 'string' || !/^[\w-]{6,128}$/.test(input.idempotencyKey) || !Number.isSafeInteger(input.expectedVersion) || (input.expectedVersion as number) < 0) throw new RequestError('INVALID_REQUEST', 'A valid request ID and portfolio version are required.');
    // A concurrent commit must become visible to the replay lookup before its version can conflict.
    // A commit compares only against the latest snapshot: two days of history usually hold it, and a year is read only
    // when they do not. Reading a year on every save made writes take seconds.
    let current = await state(ownerId, { p_history_from: new Date(Date.now() - 2 * 86_400_000).toISOString() });
    if (!current.snapshots.length) current = await state(ownerId);
    const previous = await rpc<{ action: string } | null>('get_operation_result', { p_owner_id: ownerId, p_idempotency_key: input.idempotencyKey });
    if (previous) {
      if (previous.action !== input.action) throw new RequestError('IDEMPOTENCY_CONFLICT', 'This request ID was used for a different operation.', 409);
      return;
    }
    if (current.version !== input.expectedVersion) throw new RequestError('VERSION_CONFLICT', 'Your portfolio changed on another device. Reload and try again.', 409);
    await commit(current);
  }
}
