import { hash, timingSafeEqual } from 'node:crypto';
import { AGENT_TOKEN_LIMIT, createSnapshot, exportPortfolioJson, isUuid, MANUAL_POSITION_LIMIT, parsePositionCsv, positionsToCsv, previewImport, remapImport, validateImport } from '../domain/index.ts';
import type { Account, Quote, ValuedItem } from '../domain/types.ts';
import { applyMutation, RequestError } from '../shared/operations.ts';
import { refreshProblemMessage } from '../shared/refresh-errors.ts';
import { AGENT_INSTRUCTIONS, portfolioTools, READ_ONLY_TOKEN, type AgentAccess, type AgentBackend } from './agent-tools.ts';
import { parseBinanceCredentials, verifyBinanceCredentials, withBinanceBackoff } from './binance.ts';
import { NO_HISTORY, type Database } from './database.ts';
import { verifyBridgeSettlement, applyBridgeSettlement } from './bridge-settlement.ts';
import { walletActivityAction } from './wallet-activity.ts';
import { holdingHistoryActions } from './holding-history.ts';
import { randomHex, sha256Hex } from './hash.ts';
import { readBoundedText, SourceError } from './http.ts';
import { handleMcp, mcpPreflight, mcpResponse } from './mcp.ts';
import { runRefresh } from './refresh.ts';
import { applyRomansonBalances, fetchRomansonBalances, parseRomansonCredentials, sealRomansonPassword } from './romanson.ts';
import { fetchStock, searchStocks, stockQuoteForPortfolio } from './stocks.ts';
import type { ServerConfig, StoredPortfolio } from './types.ts';

/** Who is calling: the signed-in web app, or the owner's AI agent holding a personal access token. */
type Caller = { kind: 'session' } | { kind: 'agent'; access: AgentAccess };
/** The server's request handler, plus the scheduled refresh that the process runs on a timer. */
export type PortfolioHandler = ((request: Request, clientAddress?: string) => Promise<Response>) & { cron(): Promise<Record<string, unknown>> };
/**
 * One API action and who may run it: only the signed-in app (`session`), or also an agent token that can read, or one
 * that can also edit (`write`).
 */
type Action = { access: 'session' | 'read' | 'write'; run(ownerId: string, input: Record<string, unknown>, caller: Caller): Promise<unknown> };

export const MIN_PASSWORD_LENGTH = 12;
const SESSION_COOKIE = 'portfolio_session';
const SESSION_SECONDS = 90 * 86_400;
/** The largest request: a full backup being restored. */
const MAX_BODY_BYTES = 64 * 1024 * 1024;
/** The largest request accepted before the session it comes with is checked. */
const SMALL_BODY_BYTES = 8192;
/** `…/mcp`, optionally followed by the access token for clients that accept only a URL. */
const MCP_PATH = /\/mcp(?:\/([^/]+))?\/?$/;
const AGENT_TOKEN = /^ptk_[\da-f]{64}$/;

/** A request's ISO date or UTC date-time as a full timestamp, or undefined when it is not one. */
const isoInstant = (value: unknown) =>
  typeof value === 'string' && /^\d{4}-\d{2}-\d{2}(?:T.*Z)?$/.test(value) && Number.isFinite(Date.parse(value)) ? new Date(value).toISOString() : undefined;

const stockFailures: Record<string, [number, string]> = {
  stock_invalid_query: [400, 'Use a company name or ticker of at most 100 characters.'],
  stock_invalid_symbol: [400, 'Choose a supported stock ticker.'],
  stock_not_found: [404, 'This stock is unavailable from the price provider.'],
  stock_unsupported_currency: [422, 'This stock uses an unsupported quote currency.'],
  stock_identity_changed: [409, 'The stock listing metadata changed. Your existing instrument and price have been retained.'],
  stock_rate_limited: [429, 'The stock price provider is busy. Try again later.']
};
const sourceFailure = (error: SourceError): [number, string] => {
  if (error.code.startsWith('binance_')) {
    const status = error.code === 'binance_rate_limited' ? 429 : ['binance_auth', 'binance_read_only_required'].includes(error.code) ? 422 : 503;
    return [status, refreshProblemMessage({ source: 'binance', code: error.code })];
  }
  if (error.code.startsWith('bitcoin_') || error.code.startsWith('blockscout_')) {
    const status = error.code.endsWith('rate_limited') ? 429 : 503;
    return [status, error.code.startsWith('bitcoin_') ? refreshProblemMessage({ source: 'bitcoin', code: error.code })
      : status === 429 ? 'The wallet history provider is rate limiting requests. Try again later.'
      : error.code.endsWith('invalid_response') ? 'The explorer or archive node could not verify every historical balance. Try another preview or enter dated balances by hand.'
      : 'The wallet history provider timed out or is unavailable. Try again later.'];
  }
  if (error.code.startsWith('romanson_')) {
    const status = error.code === 'romanson_auth' ? 422 : error.code === 'romanson_rate_limited' ? 429 : 503;
    return [status, refreshProblemMessage({ source: 'romanson', code: error.code })];
  }
  return stockFailures[error.code] ?? [503, 'Stock prices are temporarily unavailable. Existing prices have been retained.'];
};

/** What the database functions' refusals mean to the person who asked, by the code they raise; the status defaults to 409. */
const databaseRefusals: Record<string, [message: string, status?: number]> = {
  VERSION_CONFLICT: ['Your portfolio changed on another device. Reload and try again.'],
  PORTFOLIO_NOT_EMPTY: ['A backup can only be restored into an empty portfolio.'],
  FORBIDDEN: ['This operation is not permitted.', 403],
  NOT_FOUND: ['Record not found.'],
  IDEMPOTENCY_CONFLICT: ['This request ID was already used for another operation.'],
  TOKEN_LIMIT_REACHED: [`You can keep up to ${AGENT_TOKEN_LIMIT} access tokens. Revoke one first.`],
  INVALID_TIMEZONE: ['Choose a valid IANA time zone, such as "Europe/Berlin".'],
  POSITION_LIMIT_REACHED: [`A portfolio supports up to ${MANUAL_POSITION_LIMIT} current manual positions. Close one first.`, 422],
  ACCOUNT_SYNCING: ['This wallet is syncing with DeBank right now. Try again in a minute.']
};
/** Unique indexes whose violation means the portfolio already has that record, archived or not: index, code, message. */
const duplicateRecords: [string, string, string][] = [
  ['normalized_address', 'ADDRESS_EXISTS', 'This wallet address is already in your portfolio, possibly as an archived account. Restore or delete that account instead.'],
  ['accounts_owner_bitcoin_xpub', 'ADDRESS_EXISTS', 'This Bitcoin wallet is already tracked. Restore or delete it if archived.'],
  ['accounts_owner_binance_uid', 'BINANCE_ALREADY_CONNECTED', 'This Binance account is already connected in this portfolio, possibly in an archived account.'],
  ['accounts_owner_romanson_login', 'ROMANSON_ALREADY_CONNECTED', 'This Romanson login is already connected. Check active and archived accounts.']
];
/** A short code that ties an error the user reports to its entry in the server's log. */
const failureReference = () => crypto.randomUUID().slice(0, 8);
/** Agent wording for errors whose app message tells a person to reload or use a screen. */
const agentMessages: Record<string, string> = {
  VERSION_CONFLICT: 'The portfolio changed while this tool ran. Call get_portfolio for the latest state and try again.'
};

/**
 * The error to report for a failed database call. PostgreSQL names what it refused with a five-character code; anything
 * else, a lost connection included, says nothing about whether the call took effect, so it stays a server failure.
 */
function databaseFailure(error: unknown, name: string): unknown {
  const value = error as { message?: unknown; code?: unknown };
  if (typeof value?.code !== 'string' || !/^[\dA-Z]{5}$/.test(value.code)) return error;
  const message = String(value.message ?? '');
  const code = Object.keys(databaseRefusals).find((code) => message.includes(code));
  if (code) return new RequestError(code, databaseRefusals[code][0], databaseRefusals[code][1] ?? 409);
  // An archived or deleted-then-restored account keeps its address: the unique index names the column.
  const duplicate = value.code === '23505' ? duplicateRecords.find(([index]) => message.includes(index)) : undefined;
  if (duplicate) return new RequestError(duplicate[1], duplicate[2], 409);
  const reference = failureReference();
  console.error('Database call failed', reference, name, value.code, message);
  return new RequestError('DATABASE_ERROR', `The database refused this request, so nothing was changed by it. Try again; if it happens again, report reference ${reference}.`, 503);
}

/** Wrong passwords per client address: after five in a row each further one doubles the pause, up to 15 minutes. */
function signInLimiter() {
  const failures = new Map<string, { count: number; time: number }>();
  return {
    /** How many seconds `address` must still wait, or a way to record that this attempt failed. */
    check(address: string, now: number): { wait: number; failed?: () => void } {
      // The map is in last-failure order. Discard inactive addresses before enforcing the size cap.
      for (const [known, entry] of failures) {
        if (now - entry.time < 60 * 60_000) break;
        failures.delete(known);
      }
      const previous = failures.get(address);
      const count = previous?.count ?? 0;
      const pause = count < 5 ? 0 : Math.min(15 * 60_000, 30_000 * 2 ** (count - 5));
      const wait = Math.ceil(((previous?.time ?? 0) + pause - now) / 1000);
      if (wait > 0) return { wait };
      // Checked and recorded synchronously, so simultaneous sign-ins see the same backoff.
      failures.delete(address);
      return { wait: 0, failed: () => {
        failures.set(address, { count: count + 1, time: now });
        if (failures.size > 4096) failures.delete(failures.keys().next().value!);
      } };
    }
  };
}

export function createHandler(config: ServerConfig, database: Database, transport: typeof fetch = fetch): PortfolioHandler {
  if (config.password.length < MIN_PASSWORD_LENGTH) throw new Error(`The password must have at least ${MIN_PASSWORD_LENGTH} characters.`);
  const rpc: Database = async <T>(name: string, params: Record<string, unknown> = {}): Promise<T> => {
    try { return await database<T>(name, params); }
    catch (error) { throw databaseFailure(error, name); }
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
    return { ...reply, refresh, tag: sha256Hex(JSON.stringify(reply)) };
  };
  /** The reply to a change. Neither the app nor an agent needs history in it: the app's charts reload their own range. */
  const updated = (ownerId: string, caller: Caller) => caller.kind === 'agent' ? envelope(ownerId, NO_HISTORY) : appState(ownerId);
  const tokens = async (ownerId: string) => ({ tokens: await rpc('list_agent_tokens', { p_owner_id: ownerId }) });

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

  /** A change to accounts, positions or settings: the shared mutation, a snapshot, and one commit. */
  const mutation = (access: Action['access']): Action => ({ access, run: async (ownerId, input, caller) => {
    const action = input.action as string;
    await commitAction(input, ownerId, async (current) => {
      const now = new Date().toISOString();
      const next = applyMutation(current, action, input, ownerId, now, debank);
      if (action === 'save_position' || action === 'import_csv') {
        const instrumentIds = [...new Set(next.state.positions.filter(position => position.valuationMode === 'market' && position.instrumentId && !position.closed && !next.state.quotes.some(quote => quote.instrumentId === position.instrumentId)).map(position => position.instrumentId!))];
        if (instrumentIds.length) next.state.quotes.push(...await rpc<Quote[]>('get_instrument_quotes', { p_instrument_ids: instrumentIds }));
      }
      const args = (timestamp = now) => {
        const snapshot = createSnapshot(next.state, { id: crypto.randomUUID(), ownerId, timestamp, reason: next.reason, idempotencyKey: input.idempotencyKey as string, previous: current.snapshots.at(-1), detailed: false });
        return { p_owner_id: ownerId, p_expected_version: input.expectedVersion, p_idempotency_key: input.idempotencyKey, p_state: { ...next.state, snapshots: [] }, p_snapshot: snapshot };
      };
      if (action === 'delete_account') return rpc('delete_account', { ...args(), p_account_id: input.id });
      if (action === 'save_account') {
        const incoming = input.account as Account;
        if (['apiKey', 'secret', 'binanceCredentials', 'password', 'romansonCredentials'].some(field => Object.hasOwn(incoming, field))) {
          throw new RequestError('INVALID_DATA', 'Provide sign-in details separately from account details.', 422);
        }
        const account = next.state.accounts.find(row => row.id === incoming.id)!;
        if (input.binanceCredentials !== undefined) {
          const credentials = parseBinanceCredentials(input.binanceCredentials);
          if (account.source !== 'binance' || !credentials) throw new RequestError('INVALID_DATA', 'Enter both the Binance HMAC API key and secret for this account.', 422);
          const uid = await withBinanceBackoff(rpc, () => verifyBinanceCredentials(credentials, transport));
          if (account.binanceUid && account.binanceUid !== uid) {
            throw new RequestError('BINANCE_ACCOUNT_MISMATCH', 'These keys belong to a different Binance account. Add a separate exchange account to connect it.', 409);
          }
          account.binanceUid = uid;
          return rpc('save_binance_account', { ...args(), p_account_id: account.id, p_credentials: credentials });
        }
        if (account.source === 'binance' && !current.accounts.some(row => row.id === account.id && row.source === 'binance')) {
          throw new RequestError('INVALID_DATA', 'Enter the read-only Binance API key and secret to enable sync.', 422);
        }
        if (input.romansonCredentials !== undefined) {
          const credentials = parseRomansonCredentials(input.romansonCredentials);
          if (account.source !== 'romanson' || !credentials) throw new RequestError('INVALID_DATA', 'Enter the Romanson login and password to enable sync.', 422);
          const result = await fetchRomansonBalances(credentials, transport);
          if (account.romansonLogin && account.romansonLogin !== result.login) {
            throw new RequestError('ROMANSON_ACCOUNT_MISMATCH', 'This login belongs to a different Romanson account. Add a separate account to connect it.', 409);
          }
          account.romansonLogin = result.login;
          const checkedAt = new Date().toISOString();
          // A save reports only whether it connected; the account's syncs report price problems with their tickers.
          const observation = await applyRomansonBalances(next.state, account, result.balances, checkedAt, rpc, transport, []);
          return rpc('save_romanson_account', { ...args(checkedAt), p_account_id: account.id,
            p_observations: [observation], p_encrypted_password: sealRomansonPassword(credentials.password, config.password, account.id) });
        }
        if (account.source === 'romanson' && !current.accounts.some(row => row.id === account.id && row.source === 'romanson')) {
          throw new RequestError('INVALID_DATA', 'Enter the Romanson login and password to enable sync.', 422);
        }
      }
      return rpc('commit_portfolio', { ...args(), p_action: action, p_observations: next.state.observations.filter((row) => !current.observations.some((old) => old.id === row.id)) });
    });
    return updated(ownerId, caller);
  } });

  /** The full backup, with every detailed snapshot's items, as long as it stays within what a restore accepts. */
  const exportBackup = async (ownerId: string) => {
    const data = await rpc<StoredPortfolio>('get_backup_portfolio', { p_owner_id: ownerId });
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
        if (bytes > MAX_BODY_BYTES) throw new RequestError('EXPORT_TOO_LARGE', 'This backup exceeds the 64 MiB export limit.', 413);
        snapshot.items.push(row.item);
      }
    }
    const backup = exportPortfolioJson(data, ownerId);
    // Reserve the restore envelope, including a 128-character key and a 16-digit version.
    if (encoder.encode(backup).byteLength > MAX_BODY_BYTES - 256) throw new RequestError('EXPORT_TOO_LARGE', 'This backup exceeds the 64 MiB restore request limit.', 413);
    return { backup };
  };

  const holdingHistory = holdingHistoryActions(rpc, config, transport);
  const actions: Record<string, Action> = {
    list_agent_tokens: { access: 'session', run: tokens },
    create_agent_token: { access: 'session', run: async (ownerId, input) => {
      if (typeof input.name !== 'string' || !input.name.trim() || input.name.trim().length > 80) throw new RequestError('INVALID_REQUEST', 'Name the token in up to 80 characters.');
      if (input.access !== 'read' && input.access !== 'write') throw new RequestError('INVALID_REQUEST', 'Choose read-only or full access.');
      const secret = `ptk_${randomHex(32)}`;
      const token = await rpc('create_agent_token', { p_owner_id: ownerId, p_name: input.name.trim(), p_access: input.access, p_token_hash: sha256Hex(secret), p_token_hint: secret.slice(-4) });
      return { token, secret, ...await tokens(ownerId) };
    } },
    revoke_agent_token: { access: 'session', run: async (ownerId, input) => {
      if (!isUuid(input.id)) throw new RequestError('INVALID_REQUEST', 'Invalid token ID.');
      await rpc('revoke_agent_token', { p_owner_id: ownerId, p_token_id: input.id });
      return tokens(ownerId);
    } },
    search_stocks: { access: 'read', run: async (_, input) => {
      if (typeof input.query !== 'string') throw new RequestError('INVALID_REQUEST', 'Enter a company name or ticker.');
      return { stocks: await searchStocks(input.query, transport) };
    } },
    stock_quote: { access: 'write', run: async (ownerId, input) => {
      if (typeof input.symbol !== 'string') throw new RequestError('INVALID_REQUEST', 'Choose a stock ticker.');
      const fetched = await fetchStock(input.symbol, transport);
      const result = stockQuoteForPortfolio(fetched, await state(ownerId, NO_HISTORY));
      if (result.quote === fetched.quote) await rpc('store_quotes', { p_quotes: [result.quote], p_instruments: [result.instrument] });
      return result;
    } },
    read: { access: 'read', run: async (ownerId, input, caller) => {
      const range: Record<string, unknown> = {};
      for (const [field, parameter] of [['from', 'p_history_from'], ['to', 'p_history_to']]) {
        if (input[field] === undefined) continue;
        const instant = isoInstant(input[field]);
        if (!instant) throw new RequestError('INVALID_REQUEST', 'Use an ISO date for the history range.');
        range[parameter] = instant;
      }
      if (range.p_history_from && range.p_history_to && (range.p_history_from as string) > (range.p_history_to as string)) throw new RequestError('INVALID_REQUEST', 'The history end must be after its start.');
      if (input.historyDetails === true) range.p_history_details = true;
      if (Object.keys(range).length) return envelope(ownerId, range);
      if (caller.kind === 'agent') return envelope(ownerId, NO_HISTORY);
      // The app's start and its polls: a poll that already has this state gets only the refresh status.
      const reply = await appState(ownerId);
      return typeof input.known === 'string' && input.known === reply.tag ? { unchanged: true, refresh: reply.refresh } : reply;
    } },
    preview_bridge_settlement: { access: 'session', run: async (ownerId, input) => {
      const { evidence, observedAt } = await verifyBridgeSettlement(await state(ownerId, NO_HISTORY), input.positionId, input.transactionHash, transport);
      return { evidence, observedAt };
    } },
    settle_bridge_claim: { access: 'session', run: async (ownerId, input, caller) => {
      await commitAction(input, ownerId, async current => {
        const verified = await verifyBridgeSettlement(current, input.positionId, input.transactionHash, transport);
        const now = new Date().toISOString();
        const observation = applyBridgeSettlement(current, verified, now);
        const key = input.idempotencyKey as string;
        const snapshot = createSnapshot(current, { id: crypto.randomUUID(), ownerId, timestamp: now, reason: 'manual', idempotencyKey: key, previous: current.snapshots.at(-1), detailed: true });
        await rpc('commit_portfolio', { p_owner_id: ownerId, p_expected_version: current.version, p_idempotency_key: key,
          p_state: { accounts: current.accounts, positions: current.positions }, p_snapshot: snapshot, p_action: 'settle_bridge_claim', p_observations: [observation] });
      });
      return updated(ownerId, caller);
    } },
    wallet_activity: { access:'session', run:(ownerId,input) => walletActivityAction(ownerId,input,rpc,transport) },
    sync_wallet_activity: { access:'session', run:(ownerId,input) => walletActivityAction(ownerId,input,rpc,transport) },
    holding_history: { access: 'session', run: holdingHistory },
    save_holding_history: { access: 'session', run: holdingHistory },
    annotate_holding_transfer: { access: 'session', run: holdingHistory },
    preview_holding_history: { access: 'session', run: holdingHistory },
    backfill_holding_history: { access: 'session', run: holdingHistory },
    position_history: { access: 'session', run: async (ownerId, input) => {
      // The change column's history: daily detailed snapshots with trimmed items, and market prices, in one reply.
      const from = isoInstant(input.from);
      if (!from) throw new RequestError('INVALID_REQUEST', 'Use an ISO date for the history start.');
      const range = { p_owner_id: ownerId, p_from: from };
      const [snapshots, prices] = await Promise.all([rpc('get_position_history', range), rpc('get_price_history', range)]);
      return { snapshots, prices };
    } },
    system_status: { access: 'session', run: async () => ({ status: { ...await rpc<Record<string, unknown>>('get_system_status'), renderer: config.renderer ? { name: config.renderer.name, dailyLimitSeconds: config.renderer.dailyLimitSeconds } : null } }) },
    refresh: { access: 'write', run: async (ownerId, input, caller) => {
      if (input.accountId !== undefined && typeof input.accountId !== 'string') throw new RequestError('INVALID_REQUEST', 'Invalid account ID.');
      if (input.trigger !== undefined && input.trigger !== 'manual' && input.trigger !== 'open') throw new RequestError('INVALID_REQUEST', 'Invalid refresh trigger.');
      if (input.quotesOnly !== undefined && (typeof input.quotesOnly !== 'boolean' || input.quotesOnly && input.accountId !== undefined)) throw new RequestError('INVALID_REQUEST', 'Choose either a price refresh or an account sync.');
      const refresh = await runRefresh(ownerId, input.trigger === 'open' ? 'open' : 'manual', { accountId: input.accountId as string | undefined, quotesOnly: input.quotesOnly === true }, rpc, config, transport);
      const response = await updated(ownerId, caller);
      return { ...response, refresh: { ...response.refresh, ...refresh, errors: refresh.errors ?? [] } };
    } },
    export_csv: { access: 'read', run: async (ownerId) => ({ csv: positionsToCsv(await state(ownerId, NO_HISTORY)) }) },
    export_json: { access: 'read', run: exportBackup },
    preview_csv: { access: 'read', run: async (ownerId, input) => {
      if (typeof input.csv !== 'string') throw new RequestError('INVALID_REQUEST', 'CSV text is required.');
      if (input.timezone !== undefined && typeof input.timezone !== 'string') throw new RequestError('INVALID_REQUEST', 'Invalid time zone.');
      return { preview: parsePositionCsv(input.csv, await state(ownerId, NO_HISTORY), input.timezone as string | undefined) };
    } },
    preview_import: { access: 'session', run: async (ownerId, input) => ({ preview: { ...previewImport(input.backup), canRestore: await rpc<boolean>('can_restore_portfolio', { p_owner_id: ownerId }) } }) },
    import_json: { access: 'session', run: async (ownerId, input, caller) => {
      const { data: backup, issues } = validateImport(input.backup);
      if (!backup) throw new RequestError('INVALID_DATA', issues[0]?.message ?? 'Invalid backup.', 422);
      await commitAction(input, ownerId, async (current) => {
        const restored = remapImport(backup, ownerId, () => crypto.randomUUID(), current.instruments);
        if (!restored.snapshots.length) restored.snapshots.push(createSnapshot({ ...restored, quotes: current.quotes }, { id: crypto.randomUUID(), ownerId, timestamp: new Date().toISOString(), reason: 'import', idempotencyKey: input.idempotencyKey as string, detailed: true }));
        return rpc('restore_portfolio', { p_owner_id: ownerId, p_expected_version: input.expectedVersion, p_idempotency_key: input.idempotencyKey, p_data: restored });
      });
      return updated(ownerId, caller);
    } },
    save_account: mutation('write'),
    archive_account: mutation('write'),
    delete_account: mutation('write'),
    save_position: mutation('write'),
    close_position: mutation('write'),
    confirm_position: mutation('write'),
    confirm_account_positions: mutation('session'),
    save_settings: mutation('write'),
    import_csv: mutation('write'),
    save_observation: mutation('session')
  };

  /** Runs one portfolio action for an authenticated caller and returns the response body. */
  const execute = async (ownerId: string, input: Record<string, unknown>, caller: Caller): Promise<any> => {
    const action = input.action as string;
    const entry = Object.hasOwn(actions, action) ? actions[action] : undefined;
    // Managing tokens, sessions and restores stays with the signed-in app.
    if (caller.kind === 'agent' && (!entry || entry.access === 'session' || (entry.access === 'write' && caller.access !== 'write')))
      throw new RequestError('FORBIDDEN', entry?.access === 'write' ? READ_ONLY_TOKEN : 'This operation is only available in the web app.', 403);
    if (input.binanceCredentials !== undefined && (caller.kind !== 'session' || action !== 'save_account')) {
      throw new RequestError('FORBIDDEN', 'Manage Binance keys from the account form in the web app.', 403);
    }
    if (input.romansonCredentials !== undefined && (caller.kind !== 'session' || action !== 'save_account')) {
      throw new RequestError('FORBIDDEN', 'Manage Romanson sign-in details from the account form in the web app.', 403);
    }
    if (!entry) throw new RequestError('INVALID_REQUEST', 'Unknown operation.');
    return entry.run(ownerId, input, caller);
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
      const grant = await rpc<{ id: string; ownerId: string; access: AgentAccess } | null>('resolve_agent_token', { p_token_hash: sha256Hex(token) });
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
        unavailable: (name) => grant.access === 'read' && portfolioTools(backend, 'write').some(tool => tool.name === name) ? READ_ONLY_TOKEN : undefined });
    } catch (error) {
      return mcpResponse(error instanceof RequestError ? error.status : 503, { jsonrpc: '2.0', id: null, error: { code: -32000, message: describeError(error) } });
    }
  };

  /** A session is found by a hash of its cookie token and the password, so a new password ends every session. */
  const sessionHash = (token: string) => sha256Hex(`${token}:${config.password}`);
  const sessionToken = (request: Request) => new RegExp(`(?:^|;\\s*)${SESSION_COOKIE}=([\\da-f]{64})(?:;|$)`).exec(request.headers.get('cookie') ?? '')?.[1];
  const sessionCookie = (request: Request, token: string | null) =>
    `${SESSION_COOKIE}=${token ?? ''}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${token ? SESSION_SECONDS : 0}${new URL(request.url).protocol === 'https:' ? '; Secure' : ''}`;
  const passwordDigest = hash('sha256', config.password, 'buffer');
  const limiter = signInLimiter();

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
      const tokenHash = token && sessionHash(token);
      const resolveSession = () => tokenHash ? rpc<{ ownerId: string } | null>('resolve_session', { p_token_hash: tokenHash }) : null;
      const length = request.headers.get('content-length');
      // A larger or streaming upload needs a session before it can use the full body limit.
      const allowLargeBody = (length === null || Number(length) > SMALL_BODY_BYTES) && await resolveSession();
      let input: Record<string, unknown>;
      try { input = JSON.parse(await readBoundedText(request, allowLargeBody ? MAX_BODY_BYTES : SMALL_BODY_BYTES)); }
      catch { throw new RequestError('INVALID_REQUEST', `Provide a JSON object no larger than ${allowLargeBody ? '64 MiB' : '8 KiB'}.`); }
      if (!input || typeof input !== 'object' || Array.isArray(input) || typeof input.action !== 'string' || 'ownerId' in input || 'owner_id' in input) throw new RequestError('INVALID_REQUEST', 'Invalid request.');
      if (input.action === 'sign_in') {
        const attempt = limiter.check(clientAddress, Date.now());
        if (attempt.wait > 0) return reply({ error: { code: 'TOO_MANY_ATTEMPTS', message: `Too many wrong passwords. Try again in ${attempt.wait} seconds.` } }, 429, { 'retry-after': String(attempt.wait) });
        if (typeof input.password !== 'string' || input.password.length > 1024 || !timingSafeEqual(hash('sha256', input.password, 'buffer'), passwordDigest)) {
          attempt.failed!();
          throw new RequestError('WRONG_PASSWORD', 'Wrong password.', 401);
        }
        const token = randomHex(32);
        const session = await rpc<{ ownerId: string }>('create_session', { p_token_hash: sessionHash(token) });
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
}
