import { browser } from '$app/env';
import * as publicEnv from '$app/env/public';
import { evaluatePortfolio, mergeQuotes, type parsePositionCsv, type previewImport } from '#lib/domain/index.ts';
import type { PortfolioData, PortfolioSettings, Instrument, Quote, Snapshot } from '#lib/domain/types.ts';
import type { StockSearchResult } from '#lib/server/stocks.ts';
import { savedTrendPeriod, trendHistoryDays, type PositionHistory } from '#lib/components/display.ts';
import type { TokenTransfer, TransferNote } from '#lib/domain/types.ts';
import type { HoldingHistory } from '#lib/domain/holding-history.ts';
import type { WalletActivity, WalletActivityCursor } from '#lib/domain/wallet-activity.ts';
import { clock } from './clock';
import { applyNumberStyle } from './number-style.svelte.ts';
import { toasts } from './toasts.svelte.ts';

const environment = publicEnv as Record<string, string | undefined>;
/** The server's API, on the app's own origin: the browser sends the session cookie with every call. */
const API = '/api';
const demo = browser && environment.PUBLIC_DEMO_MODE === 'true' && ['localhost', '127.0.0.1'].includes(location.hostname);
/** The demo answers the API from this browser tab; its code loads only in demo mode. */
let demoServer: Promise<(action: string, payload: Record<string, unknown>) => Promise<any>> | null = null;
type RefreshError = { source: string; code: string; accountId?: string; retryAfter?: string };
type PendingImport = { version: number; canConfirm: boolean; warning?: string } & (
  | ({ format: 'csv'; csv: string; timezone?: string } & ReturnType<typeof parsePositionCsv>)
  | { format: 'json'; backup: unknown; counts: Pick<ReturnType<typeof previewImport>, 'accounts' | 'positions' | 'snapshots'>; issues: ReturnType<typeof previewImport>['issues'] }
);
/** How long one change-column history serves every view before the next view loads it again. */
const POSITION_HISTORY_TTL = 10 * 60_000;
export type AgentToken = { id: string; name: string; hint: string; access: 'read' | 'write'; createdAt: string; lastUsedAt: string | null };
/** Whether any snapshot is saved, and whether any of them counted a holding. */
type HistoryStatus = { snapshots: boolean; holdings: boolean };
/** A failure before the API answered with its own message: say what to do instead of naming the transport. */
export function transportFailure(status?: number) {
  if (!status) return { code: 'NETWORK_ERROR', message: 'Could not reach the server. Check your connection and try again.' };
  return { code: 'SERVICE_UNAVAILABLE', message: `The server could not handle the request (HTTP ${status}). Try again in a minute.` };
}
const historyStatus = (snapshots: Snapshot[] = []): HistoryStatus => ({ snapshots: snapshots.length > 0, holdings: snapshots.some(snapshot => snapshot.totalCount > 0) });
const DAY = 86_400_000;
/** A poll gives up sooner than other requests, so the next trigger or “Try again” sends a fresh read. */
const PORTFOLIO_READ_TIMEOUT = 15_000;
/** Any other request: longer than the server's 62-second refresh budget and the upload of a large import. */
const REQUEST_TIMEOUT = 120_000;
const timedOut = () => Object.assign(new Error('The server took too long to respond. Try again.'), { code: 'TIMEOUT' });

export const portfolio = new class {
  /** The current portfolio. The app reads it without snapshots (`snapshots` stays empty) and charts load their own range; the demo keeps all of them. */
  data = $state<PortfolioData | null>(null);
  history = $state<HistoryStatus>({ snapshots: false, holdings: false });
  profile = $state<{ id: string } | null>(null);
  /** How wallets sync with DeBank on this server: null when it has no browser for that, otherwise how many may sync. */
  debank = $state<{ walletLimit: number | null } | null>(null);
  /** Whether this browser holds a session. It is assumed on start and corrected by the first reply. */
  signedIn = $state(false);
  loading = $state(true);
  busy = $state(false);
  error = $state('');
  online = $state(true);
  private pendingImport = $state.raw<File | PendingImport | null>(null);
  get importPreview() { return this.pendingImport && 'format' in this.pendingImport ? this.pendingImport : null; }
  resetImport() { this.pendingImport = null; }
  lastExportAt = $state<string | null>(null);
  systemStatus = $state<Record<string, unknown> | null>(null);
  agentTokens = $state<AgentToken[] | null>(null);
  /** The MCP endpoint that agents connect to, served by this app. */
  readonly mcpUrl = browser ? `${location.origin}/mcp` : null;
  /** The MCP endpoint with the token in its path, for apps that accept only a server URL. */
  mcpUrlWithToken(secret: string) { return this.mcpUrl && `${this.mcpUrl}/${secret}`; }
  /** The latest refresh run the server reported, with its problems joined into one message. */
  lastRefresh = $state<{ status: string; error?: string; errors?: RefreshError[]; accountErrors?: RefreshError[]; startedAt?: string; finishedAt?: string; nextAvailableAt?: string } | null>(null);
  demo = demo;
  version = 0;
  /** Identifies the portfolio state last received, so a poll can ask whether anything changed instead of reading it again. */
  private tag: string | null = null;
  private pendingRead: Promise<void> | null = null;
  /** The overview chart's default 30 days, requested on start together with the portfolio so the chart does not wait for it. */
  private startHistory: { from: number; to: number; snapshots: Promise<Snapshot[]> } | null = null;
  private epoch = 0;
  private started = false;
  private positionHistory: { days: number; loadedAt: number; epoch: number; result: Promise<PositionHistory> } | null = null;
  /** Share the valuation across views until portfolio data or the minute clock changes. */
  private currentValuation = $derived(this.data ? evaluatePortfolio(this.data, clock.now) : null);
  get valuation() { return this.currentValuation; }

  private checkSession(epoch: number) {
    if (epoch !== this.epoch) throw new Error('Your session changed. Please try again.');
  }

  /** Sends one API action to the server, or to the demo's server in this tab, and returns its reply. */
  private async request(action: string, payload: Record<string, unknown> = {}, signal = AbortSignal.timeout(REQUEST_TIMEOUT)) {
    const epoch = this.epoch;
    if (this.demo) {
      const server = await (demoServer ??= import('./demo.ts').then(module => module.demoServer()));
      // The request goes as JSON, as it would over the network: no reactive proxies or undefined fields reach it.
      const reply = await server(action, JSON.parse(JSON.stringify(payload)));
      this.checkSession(epoch);
      return reply;
    }
    if (!navigator.onLine) throw new Error('You are offline. Changes have not been saved.');
    let response: Response;
    try { response = await fetch(API, { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action, ...payload }), signal }); }
    catch {
      if (signal.aborted) throw timedOut();
      throw Object.assign(new Error(transportFailure().message), { code: 'NETWORK_ERROR' });
    }
    const data = await response.json().catch(() => null);
    if (signal.aborted) throw timedOut();
    this.checkSession(epoch);
    const failure = data?.error ?? (response.ok && data ? null : transportFailure(response.status));
    if (failure) {
      // The session ended, here or on the server: back to the sign-in page.
      if (failure.code === 'UNAUTHORIZED') this.clear();
      throw Object.assign(new Error(failure.message ?? 'The request failed. Please try again.'), { code: failure.code });
    }
    return data;
  }

  /**
   * Whether a reply to a request sent while `requestedTag` was shown has to be read again: the shown state changed
   * since, and the reply holds other content at the same version. Quotes change without a version bump, so only a
   * fresh read tells which of the two is current.
   */
  private competes(response: any, requestedTag: string | null) {
    return requestedTag !== this.tag && response.version === this.version && response.tag !== this.tag;
  }

  /** Shows a reply unless it is older than the state shown; `requestedTag` is the tag shown when its request was sent. */
  private accept(response: any, requestedTag = this.tag) {
    if (!this.signedIn) return;
    if (typeof response.version === 'number' && response.version < this.version) return;
    // The server confirmed a tag no longer shown: it read before the change that replaced it, its refresh status too.
    if (response.unchanged && requestedTag !== this.tag) return;
    // The same state again is left in place, so charts keep the history they loaded for it.
    const same = typeof response.tag === 'string' && response.tag === this.tag;
    if ('state' in response && !same) {
      this.data = response.state;
      applyNumberStyle(response.state?.settings);
      this.history = response.history ?? historyStatus(response.state?.snapshots);
    }
    if (!response.unchanged) this.tag = typeof response.tag === 'string' ? response.tag : null;
    if (response.profile) this.profile = { id: response.profile.id };
    if ('debank' in response) this.debank = response.debank;
    if (typeof response.version === 'number') this.version = response.version;
    if (response.refresh) this.lastRefresh = { ...response.refresh, error: response.refresh.error ?? response.refresh.errors?.map((entry: { message?: string; error?: string; code?: string; source?: string }) => entry.message ?? entry.error ?? `${entry.source ?? 'Source'}: ${entry.code?.replaceAll('_', ' ') ?? 'unavailable'}`).join('; ') };
  }

  private async run(task: () => Promise<void>) {
    if (this.busy) return false;
    const epoch = this.epoch;
    this.busy = true;
    this.error = '';
    try { await task(); return true; }
    catch (error) {
      if (epoch === this.epoch) this.error = error instanceof Error ? error.message : 'Something went wrong. Please try again.';
      return false;
    }
    finally { if (epoch === this.epoch) this.busy = false; }
  }

  /** Starts the portfolio; `chart` says the page opens on a chart, whose default range is then read alongside it. */
  async init({ chart = false }: { chart?: boolean } = {}) {
    if (!browser || this.started) return;
    this.started = true;
    const updateConnection = () => {
      const wasOffline = !this.online;
      this.online = navigator.onLine;
      if (!this.online) toasts.warning('Saved data is shown. Edits can’t be saved until the connection returns.', { key: 'offline', title: 'No connection', duration: 0 });
      else if (wasOffline) { toasts.resolve('offline'); toasts.success('Connection restored.', { key: 'offline' }); void this.load(); }
    };
    updateConnection();
    window.addEventListener('online', updateConnection);
    window.addEventListener('offline', updateConnection);
    document.addEventListener('visibilitychange', () => { if (!document.hidden) void this.load(); });
    window.setInterval(() => { if (!document.hidden && this.online && !this.busy) void this.load(); }, 30_000);
    try {
      if (this.demo) {
        this.signedIn = true;
        this.accept(await this.request('read'));
      } else {
        // The session cookie is not readable here, so a session is assumed and the first reply confirms it.
        this.signedIn = true;
        // The change column's history loads alongside the portfolio instead of after the table appears.
        this.loadPositionHistory(trendHistoryDays[savedTrendPeriod()]).catch(() => {});
        if (chart && navigator.onLine) {
          const to = Date.now(), from = to - 30 * DAY;
          const snapshots = this.loadHistory(new Date(from).toISOString(), new Date(to).toISOString());
          snapshots.catch(() => {});
          this.startHistory = { from, to, snapshots };
        }
        await this.load();
        if (this.signedIn && this.data) void this.refresh(undefined, 'open');
      }
    } catch (error) { this.error = error instanceof Error ? error.message : 'Unable to load your portfolio.'; }
    finally { this.loading = false; }
  }

  async load() {
    if (this.demo || !this.signedIn || !this.online || this.busy) return;
    if (this.pendingRead) return this.pendingRead;
    const pending = this.readCurrent();
    this.pendingRead = pending;
    try { await pending; }
    finally { if (this.pendingRead === pending) this.pendingRead = null; }
  }

  private async readCurrent() {
    const epoch = this.epoch;
    try {
      const signal = AbortSignal.timeout(PORTFOLIO_READ_TIMEOUT);
      let tag: string | null, response: any;
      do {
        tag = this.tag;
        response = await this.request('read', tag ? { known: tag } : {}, signal);
        if (epoch !== this.epoch) return;
      } while (this.competes(response, tag));
      this.accept(response, tag);
      this.error = '';
      toasts.resolve('load');
    } catch (error) {
      if (epoch === this.epoch) {
        this.error = error instanceof Error ? error.message : 'Unable to load your portfolio.';
        toasts.error(this.error, { key: 'load', title: 'Your portfolio could not be updated', duration: 0, action: { label: 'Try again', run: () => this.load() } });
      }
    }
  }

  async loadHistory(from?: string, to?: string, details = false): Promise<Snapshot[]> {
    if (!this.signedIn) return [];
    // The first chart takes the range read on start when it asks for about the same one; a range that starts a little
    // earlier only adds points the chart leaves out.
    const early = this.startHistory, start = Date.parse(from ?? ''), end = Date.parse(to ?? '');
    if (early && !details && start >= early.from && start - early.from < 60_000 && end >= early.to && end - early.to < 60_000) {
      this.startHistory = null;
      return early.snapshots;
    }
    const response = await this.request('read', { from: from ?? '1970-01-01T00:00:00.000Z', ...(to ? { to } : {}), historyDetails: details });
    return (response.state as PortfolioData | null)?.snapshots ?? [];
  }

  /**
   * The change column's history for the last `days`: daily detailed snapshots with only the fields that price a holding,
   * and market prices. One request serves the overview, the asset list, account dialogs and shorter periods for a few
   * minutes; a failed request is not kept, so the next view tries again. The demo keeps its snapshots in memory.
   */
  loadPositionHistory(days: number): Promise<PositionHistory> {
    if (!this.signedIn) return Promise.resolve({ snapshots: [], prices: {} });
    // The demo's history changes with every edit in this tab, so it is read afresh.
    const cached = this.demo ? null : this.positionHistory;
    if (cached && cached.epoch === this.epoch && cached.days >= days && Date.now() - cached.loadedAt < POSITION_HISTORY_TTL) return cached.result;
    const from = new Date(Date.now() - days * 86_400_000).toISOString();
    const result: Promise<PositionHistory> = this.request('position_history', { from }).then(response => ({ snapshots: response.snapshots ?? [], prices: response.prices ?? {} }));
    const entry = { days, loadedAt: Date.now(), epoch: this.epoch, result };
    this.positionHistory = entry;
    result.catch(() => { if (this.positionHistory === entry) this.positionHistory = null; });
    return result;
  }

  walletActivity(accountId?: string, before?: WalletActivityCursor): Promise<WalletActivity> {
    return this.request('wallet_activity', { ...(accountId && { accountId }), ...(before && { before }) });
  }

  syncWalletActivity(accountId: string): Promise<WalletActivity> {
    return this.request('sync_wallet_activity', { accountId });
  }

  previewBridgeSettlement(positionId: string, transactionHash: string): Promise<{ evidence: NonNullable<import('../domain/types.ts').Observation['bridgeSettlement']>; observedAt: string }> {
    return this.request('preview_bridge_settlement', { positionId, transactionHash });
  }

  loadHoldingHistory(positionId: string): Promise<HoldingHistory> {
    return this.request('holding_history', { positionId });
  }

  saveHoldingHistory(positionId: string, at: string, quantity: string, unitPriceUsd?: string): Promise<HoldingHistory> {
    return this.request('save_holding_history', { positionId, at, quantity, unitPriceUsd });
  }

  annotateTransfer(positionId: string, at: string, transfer: TokenTransfer, note: TransferNote | null): Promise<HoldingHistory> {
    return this.request('annotate_holding_transfer', { positionId, at, hash: transfer.transactionHash, logIndex: transfer.logIndex, previous: transfer.ownerNote ?? null, note });
  }

  previewHoldingHistory(positionId: string): Promise<HoldingHistory & { previewId: string }> {
    return this.request('preview_holding_history', { positionId });
  }

  backfillHoldingHistory(positionId: string, previewId: string): Promise<HoldingHistory> {
    return this.request('backfill_holding_history', { positionId, previewId });
  }

  async searchStocks(query: string): Promise<StockSearchResult[]> {
    return (await this.request('search_stocks', { query })).stocks;
  }

  async loadStock(symbol: string): Promise<Instrument> {
    const result: { instrument: Instrument; quote: Quote } = await this.request('stock_quote', { symbol });
    if (!this.data) throw new Error('Sign in to continue.');
    this.data = { ...this.data, instruments: [...this.data.instruments.filter(item => item.id !== result.instrument.id), result.instrument], quotes: mergeQuotes(this.data.quotes, [result.quote]) };
    return result.instrument;
  }

  /** What the server reports about itself: the database's size and today's browser time. */
  async loadSystemStatus() {
    if (this.demo || !this.signedIn) return false;
    try { this.systemStatus = (await this.request('system_status')).status; return true; }
    catch (error) { toasts.error(error instanceof Error ? error.message : 'Unable to load server usage.', { key: 'system-status', title: 'Server usage is unavailable' }); return false; }
  }

  async loadAgentTokens() {
    if (this.demo || !this.signedIn) return;
    try { this.agentTokens = (await this.request('list_agent_tokens')).tokens; }
    catch (error) { toasts.error(error instanceof Error ? error.message : 'Unable to load access tokens.', { key: 'agent-tokens', title: 'Access tokens are unavailable' }); }
  }

  /** Creates an access token for an agent and returns its secret, which the server never shows again. */
  async createAgentToken(name: string, access: AgentToken['access']): Promise<string | null> {
    let secret: string | null = null;
    const done = await this.run(async () => {
      if (this.demo) throw new Error('Agent access needs the server; the demo runs in this browser only.');
      const response = await this.request('create_agent_token', { name, access });
      this.agentTokens = response.tokens;
      secret = response.secret;
    });
    return done ? secret : null;
  }

  revokeAgentToken(id: string) {
    return this.run(async () => {
      this.agentTokens = (await this.request('revoke_agent_token', { id })).tokens;
      toasts.success('Token revoked.');
    });
  }

  /** Signs this browser in with the instance's password. The server answers with the portfolio and a session cookie. */
  async signIn(password: string) {
    const done = await this.run(async () => {
      const response = await this.request('sign_in', { password });
      this.signedIn = true;
      this.accept(response);
    });
    if (done) void this.refresh(undefined, 'open');
    return done;
  }

  private clear() {
    this.epoch++;
    this.pendingRead = null;
    this.busy = false;
    this.positionHistory = null;
    this.data = null;
    this.profile = null;
    this.debank = null;
    this.signedIn = false;
    this.resetImport();
    this.lastExportAt = null;
    this.systemStatus = null;
    this.agentTokens = null;
    this.lastRefresh = null;
    this.version = 0;
    this.tag = null;
    this.startHistory = null;
    this.history = { snapshots: false, holdings: false };
    this.error = '';
    toasts.clear();
  }

  /** Ends this browser's session, or every session when `everywhere` is set. A failed request leaves it signed in. */
  async signOut(everywhere = false) {
    if (!this.demo) {
      try { await this.request(everywhere ? 'sign_out_everywhere' : 'sign_out'); }
      catch (error) { this.error = error instanceof Error ? error.message : 'Could not sign out.'; throw error; }
    }
    this.clear();
  }

  private async applyEdit(action: string, payload: Record<string, unknown>) {
    const tag = this.tag;
    let response;
    try { response = await this.request(action, { ...payload, expectedVersion: this.version, idempotencyKey: crypto.randomUUID() }); }
    catch (error) {
      // The server may still have saved it: polls show whether it did, and saving again would repeat it.
      if ((error as { code?: string }).code === 'TIMEOUT') throw new Error('The server took too long to respond. The change may still have been saved, so check before trying again.');
      throw error;
    }
    if (!this.competes(response, tag)) this.accept(response, tag);
    else {
      const epoch = this.epoch;
      await this.readCurrent();
      this.checkSession(epoch);
    }
    return response;
  }

  async mutate(action: string, payload: Record<string, unknown> = {}) {
    return this.run(async () => {
      if (!this.online) throw new Error('You are offline. Changes have not been saved.');
      await this.applyEdit(action, payload);
    });
  }

  async refresh(accountId?: string, trigger: 'manual' | 'open' = 'manual') {
    return this.run(async () => {
      if (!this.online) throw new Error('You are offline. Existing values have been kept.');
      if (this.demo) { toasts.info('Demo mode uses manual values. Market data refreshes on a running server.', { key: 'refresh' }); return; }
      const response = await this.applyEdit('refresh', { accountId, trigger, ...(trigger === 'manual' && !accountId ? { quotesOnly: true } : {}) });
      if (trigger !== 'manual') return;
      const status = response.refresh?.status;
      if (status === 'complete' && response.refresh?.updated === false) toasts.info('No new quotes were available. Market prices can be checked again after a minute and exchange rates refresh hourly.', { key: 'refresh' });
      else if (status === 'complete') toasts.success(accountId ? 'Account sync completed.' : 'Checked available prices and exchange rates.', { key: 'refresh', title: 'Refresh completed' });
      else if (status === 'running') toasts.info('A refresh is already running. Its result will appear automatically.', { key: 'refresh' });
      else if (status === 'partial') toasts.warning(response.refresh.errors?.[0]?.message ?? 'Refresh finished with source warnings. See the refresh log in Settings.', { key: 'refresh' });
      else if (status === 'deferred') toasts.warning(response.refresh.errors?.[0]?.message ?? 'Refresh was not started. Check the refresh log in Settings for the next available time.', { key: 'refresh' });
      else toasts.error('Refresh did not complete. Check the sync status before trying again.', { key: 'refresh' });
    });
  }

  saveSettings(settings: Pick<PortfolioSettings, 'timezone' | 'timeFormat' | 'numberFormat' | 'currencyFormat'>) { return this.mutate('save_settings', { settings }); }

  private download(content: string, extension: 'json' | 'csv') {
    const blob = new Blob([content], { type: extension === 'json' ? 'application/json' : 'text/csv;charset=utf-8' });
    const objectUrl = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = objectUrl;
    anchor.download = `portfolio-${new Date().toISOString().replaceAll(':', '-')}.${extension}`;
    anchor.click();
    setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
  }

  exportJson() {
    return this.run(async () => {
      if (!this.data) throw new Error('No portfolio to export.');
      this.download((await this.request('export_json')).backup, 'json');
      this.lastExportAt = new Date().toISOString();
      toasts.success('Keep it in private, durable storage.', { title: 'Backup downloaded' });
    });
  }

  exportCsv() {
    return this.run(async () => {
      if (!this.data) throw new Error('No portfolio to export.');
      this.download((await this.request('export_csv')).csv, 'csv');
      toasts.success('CSV downloaded.');
    });
  }

  previewImport(file: File, timezone?: string) {
    return this.run(async () => {
      this.pendingImport = file;
      if (file.size > 64 * 1024 * 1024) throw new Error('Backup exceeds the 64 MiB import limit.');
      const epoch = this.epoch;
      const text = await file.text();
      this.checkSession(epoch);
      if (this.pendingImport !== file) return;
      const version = this.version;
      let pending: PendingImport;
      if (file.name.toLowerCase().endsWith('.csv')) {
        if (!this.data) throw new Error('Load your portfolio before importing.');
        const result: ReturnType<typeof parsePositionCsv> = (await this.request('preview_csv', { csv: text, timezone })).preview;
        pending = { ...result, format: 'csv', csv: text, timezone, version, canConfirm: !result.issues.length && result.positions.length > 0, warning: result.duplicates.length ? 'Some rows may duplicate existing positions. Select only the rows you want to add.' : undefined };
      } else {
        let backup: unknown;
        try { backup = JSON.parse(text); } catch { throw new Error('Choose a valid JSON portfolio backup.'); }
        const { issues, accounts, positions, snapshots, valid, canRestore }: ReturnType<typeof previewImport> & { canRestore: boolean } = (await this.request('preview_import', { backup })).preview;
        pending = { format: 'json', backup, version, issues, counts: { accounts, positions, snapshots }, canConfirm: valid && canRestore, warning: canRestore ? undefined : 'A backup can only be restored into an empty portfolio. This one holds accounts or history.' };
      }
      if (this.pendingImport === file) this.pendingImport = pending;
    });
  }

  confirmImport(selectedRows?: string[]) {
    return this.run(async () => {
      const pending = this.importPreview;
      if (!pending?.canConfirm) throw new Error('Preview and validate an import first.');
      if (pending.version !== this.version) throw new Error('Your portfolio changed. Preview the import again.');
      if (pending.format === 'csv') await this.applyEdit('import_csv', { csv: pending.csv, timezone: pending.timezone, selectedRows: selectedRows ?? [] });
      else await this.applyEdit('import_json', { backup: pending.backup });
      this.resetImport();
      toasts.success('Import completed.');
    });
  }
}();
