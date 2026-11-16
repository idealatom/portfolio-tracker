import { browser } from '$app/env';
import * as publicEnv from '$app/env/public';
import { createClient, type FunctionRegion, type Session } from '@supabase/supabase-js';
import { evaluatePortfolio, createSnapshot, exportPortfolioJson, positionsToCsv, validateImport, remapImport, parsePositionCsv } from '#lib/domain/index.ts';
import type { PortfolioData, PortfolioSettings, Instrument, Quote, Snapshot } from '#lib/domain/types.ts';
import type { StockSearchResult } from '#lib/server/stocks.ts';
import { savedTrendPeriod, trendHistoryDays, type PositionHistory } from '#lib/components/display.ts';
import { clock } from './clock';
import { toasts } from './toasts.svelte.ts';

const environment = publicEnv as Record<string, string | undefined>;
const url = environment.PUBLIC_SUPABASE_URL;
const key = environment.PUBLIC_SUPABASE_ANON_KEY;
const configured = Boolean(url && key);
/**
 * The database's region. The API function runs near the caller by default and then crosses continents for each of its
 * database calls; pinning it to the database's region keeps those calls local and makes saves several times faster.
 */
const region = /^[a-z]{2}-[a-z]+-\d$/.test(environment.PUBLIC_SUPABASE_REGION ?? '') ? environment.PUBLIC_SUPABASE_REGION! : null;
const functionsUrl = configured ? `${url!.replace(/\/$/, '')}/functions/v1/portfolio-api` : null;
const regionQuery = region ? `?forceFunctionRegion=${region}` : '';
const client = configured ? createClient(url!, key!, {
  auth: { flowType: 'pkce', detectSessionInUrl: true, persistSession: true }
}) : null;
/** A local build that keeps the whole app in this browser, without the cloud project (development and browser tests). */
const localDemo = browser && environment.PUBLIC_DEMO_MODE === 'true' && ['localhost', '127.0.0.1'].includes(location.hostname);
const demoOwner = '00000000-0000-4000-8000-000000000001';
const LOCAL_DEMO_KEY = 'portfolio-demo';
/** A signed-out visitor's copy of the sample portfolio, kept for this tab only. */
const GUEST_DEMO_KEY = 'portfolio-guest-demo';
type RefreshError = { source: string; code: string; accountId?: string; retryAfter?: string };
/** How long one change-column history serves every view before the next view loads it again. */
const POSITION_HISTORY_TTL = 10 * 60_000;
export type AgentToken = { id: string; name: string; hint: string; access: 'read' | 'write'; createdAt: string; lastUsedAt: string | null };
/** Whether any snapshot is saved, and whether any of them counted a holding. */
export type HistoryStatus = { snapshots: boolean; holdings: boolean };
/** A failure before the API answered: the function client's own messages name its internals, not what to do. */
export function transportFailure(error: { name?: string; message?: string; context?: { status?: number } }) {
  if (error.name === 'FunctionsFetchError') return { code: 'NETWORK_ERROR', message: 'Could not reach the server. Check your connection and try again.' };
  if (error.name === 'FunctionsRelayError') return { code: 'SERVICE_UNAVAILABLE', message: 'The server is unavailable right now. Try again in a minute.' };
  if (error.name === 'FunctionsHttpError') return { code: 'SERVICE_UNAVAILABLE', message: `The server could not handle the request${error.context?.status ? ` (HTTP ${error.context.status})` : ''}. Try again in a minute.` };
  return error;
}
const historyStatus = (snapshots: Snapshot[] = []): HistoryStatus => ({ snapshots: snapshots.length > 0, holdings: snapshots.some(snapshot => snapshot.totalCount > 0) });
const DAY = 86_400_000;

export const portfolio = new class {
  /** The current portfolio. The app reads it without snapshots (`snapshots` stays empty) and charts load their own range; the demo keeps all of them. */
  data = $state<PortfolioData | null>(null);
  history = $state<HistoryStatus>({ snapshots: false, holdings: false });
  profile = $state<{ id: string; active: boolean; operator: boolean; email?: string } | null>(null);
  session = $state<Session | { user: { id: string; email: string } } | null>(null);
  loading = $state(true);
  busy = $state(false);
  error = $state('');
  online = $state(true);
  importPreview = $state<any>(null);
  invitationUrl = $state<string | null>(null);
  lastExportAt = $state<string | null>(null);
  operatorStatus = $state<Record<string, unknown> | null>(null);
  agentTokens = $state<AgentToken[] | null>(null);
  /** The MCP endpoint that agents connect to, served by the project's portfolio-api function. */
  readonly mcpUrl = functionsUrl && `${functionsUrl}/mcp${regionQuery}`;
  /** The MCP endpoint with the token in its path, for apps that accept only a server URL. */
  mcpUrlWithToken(secret: string) { return functionsUrl && `${functionsUrl}/mcp/${secret}${regionQuery}`; }
  refreshRuns = $state<Array<{ status: string; error?: string; errors?: RefreshError[]; accountErrors?: RefreshError[]; startedAt?: string; finishedAt?: string; nextAvailableAt?: string }>>([]);
  configured = configured;
  /** The portfolio lives in this browser and never reaches the cloud project: the local demo, or a guest's sample. */
  demo = $state(localDemo);
  /** A signed-out visitor exploring the sample portfolio until they sign in. */
  guest = $state(false);
  version = 0;
  /** Identifies the portfolio state last received, so a poll can ask whether anything changed instead of reading it again. */
  private tag: string | null = null;
  /** The overview chart's default 30 days, requested on start together with the portfolio so the chart does not wait for it. */
  private startHistory: { from: number; to: number; snapshots: Promise<Snapshot[]> } | null = null;
  private epoch = 0;
  private started = false;
  private importBackup: unknown = null;
  private importingVersion = 0;
  private importCsv: string | null = null;
  private importTimezone: string | undefined;
  private positionHistory: { days: number; loadedAt: number; epoch: number; result: Promise<PositionHistory> } | null = null;
  get valuation() { return this.data ? evaluatePortfolio(this.data, clock.now) : null; }

  private async request(action: string, payload: Record<string, unknown> = {}) {
    if (!navigator.onLine) throw new Error('You are offline. Changes have not been saved.');
    if (!client) throw new Error('Connect Supabase before saving a portfolio.');
    const epoch = this.epoch;
    const { data, error } = await client.functions.invoke('portfolio-api', { body: { action, ...payload }, ...(region ? { region: region as FunctionRegion } : {}) });
    if (epoch !== this.epoch) throw new Error('Your session changed. Please try again.');
    const failure = error ? (await error.context?.json?.().catch(() => null))?.error ?? transportFailure(error) : data?.error;
    if (failure) throw Object.assign(new Error(typeof failure === 'string' ? failure : failure.message ?? 'The request failed. Please try again.'), { code: failure.code });
    return data;
  }

  private accept(response: any) {
    if (!this.session) return;
    if (response.profile?.active !== false && typeof response.version === 'number' && response.version < this.version) return;
    // The same state again is left in place, so charts keep the history they loaded for it.
    const same = typeof response.tag === 'string' && response.tag === this.tag;
    if ('state' in response && !same) {
      this.data = response.state;
      this.history = response.history ?? historyStatus(response.state?.snapshots);
    }
    if (!response.unchanged) this.tag = typeof response.tag === 'string' ? response.tag : null;
    if (response.profile) this.profile = { ...response.profile, email: this.session?.user.email };
    if (typeof response.version === 'number') this.version = response.version;
    if (response.refresh) this.refreshRuns = [{ ...response.refresh, error: response.refresh.error ?? response.refresh.errors?.map((entry: { message?: string; error?: string; code?: string; source?: string }) => entry.message ?? entry.error ?? `${entry.source ?? 'Source'}: ${entry.code?.replaceAll('_', ' ') ?? 'unavailable'}`).join('; ') }];
    if (this.demo && this.data) {
      // Storage can be full or blocked; the demo then keeps its changes until the page is reloaded.
      try { sessionStorage.setItem(this.guest ? GUEST_DEMO_KEY : LOCAL_DEMO_KEY, JSON.stringify({ state: this.data, version: this.version })); } catch {}
    }
  }

  /**
   * Shows a signed-out visitor the sample portfolio. Nothing reaches the cloud project; changes stay in this tab. A
   * sign-in replaces it with the visitor's own portfolio.
   */
  private async startGuest() {
    if (this.guest || this.session) return;
    this.guest = true;
    this.loading = true;
    const epoch = this.epoch;
    try {
      let saved: { state: PortfolioData; version: number } | null = null;
      try { saved = JSON.parse(sessionStorage.getItem(GUEST_DEMO_KEY) ?? 'null'); } catch {}
      if (!saved?.state?.accounts) saved = null;
      const state = saved ? null : (await import('#lib/domain/demo.ts')).createDemoPortfolio({ stepHours: 6, timezone: Intl.DateTimeFormat().resolvedOptions().timeZone });
      // A sign-in that finished meanwhile wins.
      if (epoch !== this.epoch || !this.guest) return;
      this.demo = true;
      this.session = { user: { id: demoOwner, email: '' } };
      this.profile = { id: demoOwner, active: true, operator: false };
      this.accept(saved ?? { state, version: 1 });
    } finally { this.loading = false; }
  }

  private async run(task: () => Promise<void>) {
    if (this.busy) return false;
    this.busy = true;
    this.error = '';
    try { await task(); return true; }
    catch (error) { this.error = error instanceof Error ? error.message : 'Something went wrong. Please try again.'; return false; }
    finally { this.busy = false; }
  }

  /** Starts the portfolio; `chart` says the page opens on a chart, whose default range is then read alongside it. */
  async init({ chart = false }: { chart?: boolean } = {}) {
    if (!browser || this.started) return;
    this.started = true;
    this.online = navigator.onLine;
    window.addEventListener('online', () => { this.online = true; void this.load(); });
    window.addEventListener('offline', () => { this.online = false; });
    document.addEventListener('visibilitychange', () => { if (!document.hidden) void this.load(); });
    window.setInterval(() => { if (!document.hidden && this.online && !this.busy) void this.load(); }, 30_000);
    const invitationParams = new URLSearchParams(location.hash.slice(1));
    const invitation = invitationParams.get('token') ?? invitationParams.get('invite');
    if (invitation) {
      sessionStorage.setItem('portfolio-invitation', invitation);
      history.replaceState(null, '', location.pathname + location.search);
    }
    try {
      if (this.demo) {
        this.session = { user: { id: demoOwner, email: 'demo@example.test' } };
        this.profile = { id: demoOwner, active: true, operator: true, email: 'demo@example.test' };
        const saved = sessionStorage.getItem(LOCAL_DEMO_KEY);
        if (saved) this.accept(JSON.parse(saved));
        else this.data = { accounts: [], positions: [], instruments: [], quotes: [], observations: [], snapshots: [], settings: { timezone: Intl.DateTimeFormat().resolvedOptions().timeZone, observationStartedAt: null } };
      } else if (client) {
        const { data, error } = await client.auth.getSession();
        if (error) throw error;
        this.session = data.session;
        // The change column's history loads alongside the portfolio instead of after the table appears.
        if (this.session) this.loadPositionHistory(trendHistoryDays[savedTrendPeriod()]).catch(() => {});
        client.auth.onAuthStateChange((event, session) => {
          // A guest keeps exploring the sample until a real sign-in replaces it.
          if (this.guest && !session) return;
          if (this.guest || event === 'SIGNED_OUT' || (this.session && session?.user.id !== this.session.user.id)) this.clear();
          this.session = session;
          if (session && event !== 'INITIAL_SESSION') setTimeout(() => { void this.load(); }, 0);
          // Signing out returns to the sample portfolio.
          if (!session) setTimeout(() => { void this.startGuest(); }, 0);
        });
        if (chart && this.session && navigator.onLine) {
          const to = Date.now(), from = to - 30 * DAY;
          const snapshots = this.loadHistory(new Date(from).toISOString(), new Date(to).toISOString());
          snapshots.catch(() => {});
          this.startHistory = { from, to, snapshots };
        }
        if (this.session) {
          await this.load();
          if (this.profile?.active) void this.refresh(undefined, 'open');
        } else await this.startGuest();
      }
    } catch (error) { this.error = error instanceof Error ? error.message : 'Unable to load your portfolio.'; }
    finally { this.loading = false; }
  }

  async load() {
    if (this.demo || !this.session || !this.online || this.busy) return;
    const epoch = this.epoch;
    try {
      const response = await this.request('read', this.tag ? { known: this.tag } : {});
      if (epoch !== this.epoch) return;
      this.accept(response);
      const token = sessionStorage.getItem('portfolio-invitation');
      if (token) {
        if (!(response.unchanged ? this.profile : response.profile)?.active) {
          await this.request('activate_invitation', { token });
          this.accept(await this.request('read'));
        }
        sessionStorage.removeItem('portfolio-invitation');
      }
      if (epoch === this.epoch) { this.error = ''; toasts.resolve('load'); }
    } catch (error) {
      if (epoch === this.epoch) {
        if (['INVITATION_INVALID', 'PROFILE_ALREADY_ACTIVE'].includes((error as { code?: string }).code ?? '')) sessionStorage.removeItem('portfolio-invitation');
        this.error = error instanceof Error ? error.message : 'Unable to load your portfolio.';
        toasts.error(this.error, { key: 'load', title: 'Your portfolio could not be updated', duration: 0, action: { label: 'Try again', run: () => this.load() } });
      }
    }
  }

  async loadHistory(from?: string, to?: string, details = false): Promise<Snapshot[]> {
    if (this.demo) return this.data?.snapshots ?? [];
    if (!this.session) return [];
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
    if (this.demo) return Promise.resolve({ snapshots: (this.data?.snapshots ?? []).filter(snapshot => snapshot.detailed), prices: {} });
    if (!this.session) return Promise.resolve({ snapshots: [], prices: {} });
    const cached = this.positionHistory;
    if (cached && cached.epoch === this.epoch && cached.days >= days && Date.now() - cached.loadedAt < POSITION_HISTORY_TTL) return cached.result;
    const from = new Date(Date.now() - days * 86_400_000).toISOString();
    const result: Promise<PositionHistory> = this.request('position_history', { from }).then(response => ({ snapshots: response.snapshots ?? [], prices: response.prices ?? {} }));
    const entry = { days, loadedAt: Date.now(), epoch: this.epoch, result };
    this.positionHistory = entry;
    result.catch(() => { if (this.positionHistory === entry) this.positionHistory = null; });
    return result;
  }

  async searchStocks(query: string): Promise<StockSearchResult[]> {
    if (this.demo) return (this.data?.instruments ?? []).filter(item => ['equity', 'fund'].includes(item.assetType) && `${item.symbol} ${item.name}`.toLowerCase().includes(query.toLowerCase())).map(item => ({ symbol: item.providerId ?? item.symbol, name: item.name, exchange: item.exchange, assetType: item.assetType as 'equity' | 'fund' }));
    return (await this.request('search_stocks', { query })).stocks;
  }

  async loadStock(symbol: string): Promise<Instrument> {
    let result: { instrument: Instrument; quote: Quote };
    if (this.demo) {
      const instrument = this.data?.instruments.find(item => item.providerId === symbol && ['equity', 'fund'].includes(item.assetType));
      const quote = this.data?.quotes.find(item => item.instrumentId === instrument?.id && item.kind !== 'fx');
      if (!instrument || !quote) throw new Error('This demo has no quote for that ticker.');
      result = { instrument, quote };
    } else result = await this.request('stock_quote', { symbol });
    if (!this.data) throw new Error('Sign in to continue.');
    const current = this.data.quotes.find(item => item.id === result.quote.id);
    const quote = current && Date.parse(current.observedAt) > Date.parse(result.quote.observedAt) ? current : result.quote;
    this.data = { ...this.data, instruments: [...this.data.instruments.filter(item => item.id !== result.instrument.id), result.instrument], quotes: [...this.data.quotes.filter(item => item.id !== quote.id), quote] };
    return result.instrument;
  }

  async loadOperatorStatus() {
    if (this.demo || !this.profile?.operator) return false;
    try { this.operatorStatus = (await this.request('operator_status')).quotas; return true; }
    catch (error) { toasts.error(error instanceof Error ? error.message : 'Unable to load project usage.', { key: 'operator-status', title: 'Project usage is unavailable' }); return false; }
  }

  async loadAgentTokens() {
    if (this.demo || !this.session) return;
    try { this.agentTokens = (await this.request('list_agent_tokens')).tokens; }
    catch (error) { toasts.error(error instanceof Error ? error.message : 'Unable to load access tokens.', { key: 'agent-tokens', title: 'Access tokens are unavailable' }); }
  }

  /** Creates an access token for an agent and returns its secret, which the server never shows again. */
  async createAgentToken(name: string, access: AgentToken['access']): Promise<string | null> {
    let secret: string | null = null;
    const done = await this.run(async () => {
      if (this.demo) throw new Error('Agent access requires a connected Supabase project.');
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

  async signIn(inviteToken?: string) {
    await this.run(async () => {
      if (!client) throw new Error('Supabase is not configured. Follow the setup guide to enable Google sign-in.');
      if (inviteToken) sessionStorage.setItem('portfolio-invitation', inviteToken);
      const { error } = await client.auth.signInWithOAuth({ provider: 'google', options: { redirectTo: `${location.origin}/auth/callback` } });
      if (error) throw error;
    });
  }

  private clear() {
    this.epoch++;
    if (this.guest) {
      this.guest = false;
      this.demo = localDemo;
      try { sessionStorage.removeItem(GUEST_DEMO_KEY); } catch {}
    }
    this.positionHistory = null;
    this.data = null;
    this.profile = null;
    this.session = null;
    this.importPreview = null;
    this.importBackup = null;
    this.invitationUrl = null;
    this.lastExportAt = null;
    this.operatorStatus = null;
    this.agentTokens = null;
    this.importCsv = null;
    this.refreshRuns = [];
    this.version = 0;
    this.tag = null;
    this.startHistory = null;
    this.history = { snapshots: false, holdings: false };
    this.error = '';
    toasts.clear();
  }

  async signOut() {
    this.clear();
    sessionStorage.removeItem('portfolio-invitation');
    if (client) {
      const { error } = await client.auth.signOut({ scope: 'local' });
      if (error) { this.error = error.message; throw error; }
    }
  }

  async mutate(action: string, payload: Record<string, unknown> = {}) {
    return this.run(async () => {
      if (!this.online) throw new Error('You are offline. Changes have not been saved.');
      if (action === 'create_invitation') {
        if (this.demo) throw new Error('Invitations require a connected Supabase project.');
        const response = await this.request(action);
        this.invitationUrl = response.url ?? `${location.origin}/join#invite=${encodeURIComponent(response.token)}`;
        return;
      }
      if (this.demo) {
        if (!this.data) throw new Error('Sign in to continue.');
        const { applyMutation } = await import('#lib/shared/operations.ts');
        const now = new Date().toISOString();
        const { state, reason } = applyMutation(structuredClone($state.snapshot(this.data)), action, payload, demoOwner, now);
        state.snapshots.push(createSnapshot(state, { id: crypto.randomUUID(), ownerId: demoOwner, reason, timestamp: now, idempotencyKey: crypto.randomUUID(), previous: state.snapshots.at(-1) }));
        this.accept({ state, version: this.version + 1 });
      } else {
        this.accept(await this.request(action, { ...payload, expectedVersion: this.version, idempotencyKey: crypto.randomUUID() }));
      }
    });
  }

  async refresh(accountId?: string, trigger: 'manual' | 'open' = 'manual') {
    return this.run(async () => {
      if (!this.online) throw new Error('You are offline. Existing values have been kept.');
      if (this.demo) { toasts.info(this.guest ? 'The demo uses sample prices. Sign in to track live market data.' : 'Demo mode uses manual values. Connect Supabase to refresh market data.', { key: 'refresh' }); return; }
      const response = await this.request('refresh', { accountId, trigger, expectedVersion: this.version, idempotencyKey: crypto.randomUUID() });
      this.accept(response);
      if (trigger !== 'manual') return;
      const status = response.refresh?.status;
      if (status === 'complete') toasts.success('Manual balances keep their confirmation dates.', { key: 'refresh', title: 'Refresh completed' });
      else if (status === 'running') toasts.info('A refresh is already running. Its result will appear automatically.', { key: 'refresh' });
      else if (status === 'partial') toasts.warning('Refresh finished with source warnings. Check the account’s sync status.', { key: 'refresh' });
      else if (status === 'deferred') toasts.warning('Refresh was not started. Check the sync status and try again after the indicated time.', { key: 'refresh' });
      else toasts.error('Refresh did not complete. Check the sync status before trying again.', { key: 'refresh' });
    });
  }

  saveSettings(settings: Pick<PortfolioSettings, 'timezone' | 'timeFormat'>) { return this.mutate('save_settings', { settings }); }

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
      const value = this.demo ? exportPortfolioJson(this.data, demoOwner) : (await this.request('export_json')).backup;
      this.download(typeof value === 'string' ? value : JSON.stringify(value, null, 2), 'json');
      this.lastExportAt = new Date().toISOString();
      toasts.success('Keep it in private, durable storage.', { title: 'Backup downloaded' });
    });
  }

  exportCsv() {
    return this.run(async () => {
      if (!this.data) throw new Error('No portfolio to export.');
      const value = this.demo ? positionsToCsv(this.data) : (await this.request('export_csv')).csv;
      this.download(value, 'csv');
      toasts.success('CSV downloaded.');
    });
  }

  previewImport(file: File, timezone?: string) {
    return this.run(async () => {
      this.importBackup = null;
      this.importPreview = null;
      this.importCsv = null;
      this.importTimezone = timezone;
      if (file.size > 64 * 1024 * 1024) throw new Error('Backup exceeds the 64 MiB import limit.');
      const text = await file.text();
      if (file.name.toLowerCase().endsWith('.csv')) {
        if (!this.data) throw new Error('Load your portfolio before importing.');
        this.importCsv = text;
        this.importingVersion = this.version;
        const result = this.demo ? parsePositionCsv(text, this.data, timezone) : (await this.request('preview_csv', { csv: text, timezone })).preview;
        this.importPreview = { ...result, format: 'csv', errors: result.issues, canConfirm: !result.issues?.length && result.positions?.length > 0, warnings: result.duplicates?.length ? ['Some rows may duplicate existing positions. Select only the rows you want to add.'] : [] };
        return;
      }
      try { this.importBackup = JSON.parse(text); } catch { throw new Error('Choose a valid JSON portfolio backup.'); }
      this.importingVersion = this.version;
      if (this.demo) {
        const result = validateImport(this.importBackup);
        const nonempty = Boolean(this.data?.accounts.length || this.data?.positions.length || this.history.snapshots);
        this.importPreview = { ...result, format: 'json', errors: result.issues, canConfirm: !!result.data && !result.issues.length && !nonempty, warnings: nonempty ? ['Replacing a nonempty portfolio requires a verified durable backup and is blocked.'] : [] };
      } else {
        const preview = (await this.request('preview_import', { backup: this.importBackup })).preview;
        const nonempty = Boolean(this.data?.accounts.length || this.data?.positions.length || this.history.snapshots);
        this.importPreview = { ...preview, format: 'json', errors: preview.issues, counts: { accounts: preview.accounts, positions: preview.positions, snapshots: preview.snapshots }, canConfirm: preview.valid && !nonempty, warnings: nonempty ? ['Replacing a nonempty portfolio requires a verified durable backup and is blocked.'] : [] };
      }
    });
  }

  confirmImport(selectedRows?: string[]) {
    return this.run(async () => {
      if (!this.importPreview?.canConfirm || (!this.importBackup && !this.importCsv)) throw new Error('Preview and validate an import first.');
      if (this.importingVersion !== this.version) throw new Error('Your portfolio changed. Preview the import again.');
      if (this.importCsv) {
        const payload = { csv: this.importCsv, selectedRows: selectedRows ?? [], timezone: this.importTimezone, expectedVersion: this.importingVersion, idempotencyKey: crypto.randomUUID() };
        if (this.demo) {
          const { applyMutation } = await import('#lib/shared/operations.ts');
          const now = new Date().toISOString();
          const { state, reason } = applyMutation(structuredClone($state.snapshot(this.data!)), 'import_csv', payload, demoOwner, now);
          state.snapshots.push(createSnapshot(state, { id: crypto.randomUUID(), ownerId: demoOwner, reason, timestamp: now, idempotencyKey: payload.idempotencyKey, previous: state.snapshots.at(-1) }));
          this.accept({ state, version: this.version + 1 });
        } else this.accept(await this.request('import_csv', payload));
        this.importCsv = null;
        this.importPreview = null;
        toasts.success('Import completed.');
        return;
      }
      if (this.demo) {
        if (this.data?.accounts.length || this.data?.positions.length || this.data?.snapshots.length) throw new Error('Restore is available only for an empty portfolio.');
        const result = validateImport(this.importBackup);
        if (!result.data || result.issues.length) throw new Error('The backup is not valid.');
        const state = remapImport(result.data, demoOwner, () => crypto.randomUUID());
        this.accept({ state, version: this.version + 1 });
      } else this.accept(await this.request('import_json', { backup: this.importBackup, expectedVersion: this.importingVersion, idempotencyKey: crypto.randomUUID() }));
      this.importBackup = null;
      this.importPreview = null;
      toasts.success('Import completed.');
    });
  }
}();
