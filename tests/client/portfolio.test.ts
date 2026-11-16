import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Instrument, PortfolioData, Quote, Snapshot } from '../../src/lib/domain/types.ts';

const { invoke, signOut, getSession, onAuthStateChange } = vi.hoisted(() => ({ invoke: vi.fn(), signOut: vi.fn(), getSession: vi.fn(), onAuthStateChange: vi.fn() }));
vi.mock('$app/env', () => ({ browser: false }));
vi.mock('$app/env/public', () => ({ PUBLIC_SUPABASE_URL: 'https://example.supabase.co', PUBLIC_SUPABASE_ANON_KEY: 'test', PUBLIC_DEMO_MODE: 'false', PUBLIC_SUPABASE_REGION: '' }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => ({ functions: { invoke }, auth: { signOut, getSession, onAuthStateChange } }) }));

const empty = (): PortfolioData => ({ accounts: [], positions: [], instruments: [], quotes: [], observations: [], snapshots: [], settings: { timezone: 'UTC', observationStartedAt: null } });

describe('client session and concurrent reads', () => {
  beforeEach(() => {
    vi.resetModules(); vi.clearAllMocks();
    vi.stubGlobal('navigator', { onLine: true });
    vi.stubGlobal('sessionStorage', { getItem: () => null, removeItem: vi.fn() });
  });

  async function signedIn() {
    const { portfolio } = await import('../../src/lib/client/portfolio.svelte.ts');
    portfolio.session = { user: { id: 'user-one', email: 'one@example.test' } };
    portfolio.data = empty();
    return portfolio;
  }

  it('does not roll back a successful save when an older read finishes later', async () => {
    const portfolio = await signedIn();
    let finishRead!: (value: unknown) => void;
    invoke.mockImplementationOnce(() => new Promise((resolve) => { finishRead = resolve; }));
    const read = portfolio.load();
    const updated = empty(); updated.settings.timezone = 'Europe/London';
    invoke.mockResolvedValueOnce({ data: { state: updated, version: 2 }, error: null });
    expect(await portfolio.mutate('save_settings', { settings: updated.settings })).toBe(true);
    finishRead({ data: { state: empty(), version: 1 }, error: null });
    await read;
    expect(portfolio.data?.settings.timezone).toBe('Europe/London');
    expect(portfolio.version).toBe(2);
  });

  it('history requests do not replace current portfolio state or each other', async () => {
    const portfolio = await signedIn();
    portfolio.version = 4;
    const historical = empty(); historical.settings.timezone = 'Europe/Paris';
    invoke.mockResolvedValueOnce({ data: { state: historical, version: 3 }, error: null });
    expect(await portfolio.loadHistory('2020-01-01T00:00:00Z', undefined, true)).toEqual([]);
    expect(invoke).toHaveBeenCalledWith('portfolio-api', { body: { action: 'read', from: '2020-01-01T00:00:00Z', historyDetails: true } });
    expect(portfolio.data?.settings.timezone).toBe('UTC');
    expect(portfolio.version).toBe(4);
  });

  it('shares one change-column history between views and shorter periods, and retries after a failure', async () => {
    const portfolio = await signedIn();
    const history = { snapshots: [{ timestamp: '2026-11-13T00:10:00Z', items: [] }], prices: { eth: [[1794614400, '2000']] } };
    invoke.mockResolvedValueOnce({ data: history, error: null });
    const before = Date.now();
    const [first, second] = await Promise.all([portfolio.loadPositionHistory(9), portfolio.loadPositionHistory(9)]);
    expect(first).toEqual(history);
    expect(second).toBe(first);
    expect(invoke).toHaveBeenCalledTimes(1);
    const { body } = invoke.mock.calls[0][1] as { body: { action: string; from: string } };
    expect(body.action).toBe('position_history');
    expect(before - Date.parse(body.from)).toBeGreaterThanOrEqual(9 * 86_400_000 - 1000);
    expect(await portfolio.loadPositionHistory(3)).toBe(first);
    expect(invoke).toHaveBeenCalledTimes(1);

    invoke.mockResolvedValueOnce({ data: { error: { code: 'DATABASE_ERROR', message: 'Down' } }, error: null });
    await expect(portfolio.loadPositionHistory(32)).rejects.toThrow('Down');
    invoke.mockResolvedValueOnce({ data: { snapshots: [], prices: {} }, error: null });
    expect(await portfolio.loadPositionHistory(32)).toEqual({ snapshots: [], prices: {} });
    expect(invoke).toHaveBeenCalledTimes(3);
  });

  it.each(['deferred', 'running', 'partial', 'complete'])('reports the actual refresh outcome (%s) without changing confirmation dates', async (status) => {
    const portfolio = await signedIn();
    const refreshed = empty();
    refreshed.observations.push({ id: 'observation', ownerId: 'user-one', accountId: 'wallet', positionId: null, source: 'debank', observedAt: '2026-10-09T18:46:00Z', fetchedAt: '2026-10-09T18:46:00Z', sourceAge: 'just now', parserVersion: '1', totalValueUsd: '100', detailComplete: true });
    invoke.mockResolvedValueOnce({ data: { state: refreshed, version: 1, refresh: { status, nextAvailableAt: '2026-10-10T00:46:00Z' } }, error: null });
    const { toasts } = await import('../../src/lib/client/toasts.svelte.ts');
    await portfolio.refresh('wallet');
    expect(toasts.items).toHaveLength(1);
    const [toast] = toasts.items;
    expect(toast.kind).toBe(status === 'complete' ? 'success' : status === 'running' ? 'info' : 'warning');
    expect(`${toast.title ?? ''} ${toast.message}`).toMatch(status === 'deferred' ? /not started/i : status === 'running' ? /already running/i : status === 'partial' ? /warnings/i : /completed/i);
    expect(portfolio.data?.observations[0].fetchedAt).toBe('2026-10-09T18:46:00Z');
  });

  it('keeps one retryable toast while background reads fail and removes it once a read succeeds', async () => {
    const portfolio = await signedIn();
    const { toasts } = await import('../../src/lib/client/toasts.svelte.ts');
    invoke.mockResolvedValueOnce({ data: { error: 'Service unavailable.' }, error: null }).mockResolvedValueOnce({ data: { error: 'Service unavailable.' }, error: null });
    await portfolio.load();
    await portfolio.load();
    expect(toasts.items).toEqual([expect.objectContaining({ kind: 'error', key: 'load', message: 'Service unavailable.', duration: 0, action: expect.objectContaining({ label: 'Try again' }) })]);
    invoke.mockResolvedValueOnce({ data: { state: empty(), version: 1 }, error: null });
    await portfolio.load();
    expect(toasts.items).toEqual([]);
  });

  it('loads an active portfolio even when a stale invitation is present', async () => {
    const portfolio = await signedIn();
    vi.stubGlobal('sessionStorage', { getItem: () => 'already-used-token', removeItem: vi.fn() });
    invoke.mockResolvedValueOnce({ data: { state: empty(), version: 1, profile: { id: 'user-one', active: true, operator: false } }, error: null });
    await portfolio.load();
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(portfolio.profile?.active).toBe(true);
    expect(sessionStorage.removeItem).toHaveBeenCalledWith('portfolio-invitation');
    expect(portfolio.error).toBe('');
  });

  it('signs out this device and discards an old in-flight response', async () => {
    const portfolio = await signedIn();
    let finishRead!: (value: unknown) => void;
    invoke.mockImplementationOnce(() => new Promise((resolve) => { finishRead = resolve; }));
    const read = portfolio.load();
    signOut.mockResolvedValueOnce({ error: null });
    await portfolio.signOut();
    finishRead({ data: { state: empty(), version: 1 }, error: null });
    await read;
    expect(signOut).toHaveBeenCalledWith({ scope: 'local' });
    expect(portfolio.data).toBeNull();
    expect(portfolio.session).toBeNull();
  });

  it('clears an invalid invitation while preserving a visible activation error', async () => {
    const portfolio = await signedIn();
    vi.stubGlobal('sessionStorage', { getItem: () => 'expired-token', removeItem: vi.fn() });
    invoke.mockResolvedValueOnce({ data: { state: null, version: 0, profile: { id: 'user-one', active: false, operator: false } }, error: null });
    invoke.mockResolvedValueOnce({ data: { error: { code: 'INVITATION_INVALID', message: 'This invitation has expired.' } }, error: null });
    await portfolio.load();
    expect(sessionStorage.removeItem).toHaveBeenCalledWith('portfolio-invitation');
    expect(portfolio.error).toBe('This invitation has expired.');
    expect(portfolio.data).toBeNull();
  });

  it('keeps private data cleared and exposes a sign-out failure', async () => {
    const portfolio = await signedIn();
    signOut.mockResolvedValueOnce({ error: new Error('Unable to sign out.') });
    await expect(portfolio.signOut()).rejects.toThrow('Unable to sign out.');
    expect(portfolio.data).toBeNull();
    expect(portfolio.error).toBe('Unable to sign out.');
  });

  it('clears cached data when workspace access has been deactivated', async () => {
    const portfolio = await signedIn();
    portfolio.version = 8;
    invoke.mockResolvedValueOnce({ data: { state: null, version: 0, profile: { id: 'user-one', active: false, operator: false } }, error: null });
    await portfolio.load();
    expect(portfolio.data).toBeNull();
    expect(portfolio.profile?.active).toBe(false);
  });

  it('retains the fresher quote when requests finish out of order', async () => {
    const portfolio = await signedIn();
    const instrument: Instrument = { id: 'yahoo:AAPL', symbol: 'AAPL', name: 'Apple', assetType: 'equity', currency: 'USD', quoteUnitFactor: '1', provider: 'yahoo', providerId: 'AAPL', exchange: 'NMS', isin: null, chainId: null, contractAddress: null, native: false, iconUrl: null };
    const quote: Quote = { id: instrument.id, instrumentId: instrument.id, price: '100', currency: 'USD', kind: 'delayed', source: 'Yahoo Finance', observedAt: '2026-10-09T10:00:00Z', fetchedAt: '2026-10-09T10:00:00Z', dataDate: null, stale: false };
    let older!: (value: unknown) => void;
    let newer!: (value: unknown) => void;
    invoke.mockImplementationOnce(() => new Promise(resolve => older = resolve)).mockImplementationOnce(() => new Promise(resolve => newer = resolve));
    const first = portfolio.loadStock('AAPL');
    const second = portfolio.loadStock('AAPL');
    newer({ data: { instrument, quote: { ...quote, price: '110', observedAt: '2026-10-09T11:00:00Z' } }, error: null });
    await second;
    older({ data: { instrument, quote }, error: null });
    await first;
    expect(portfolio.data?.quotes).toHaveLength(1);
    expect(portfolio.data?.quotes[0]).toMatchObject({ price: '110', observedAt: '2026-10-09T11:00:00Z' });
    expect(portfolio.data?.instruments).toHaveLength(1);
  });
});

describe('reading the current state', () => {
  beforeEach(() => {
    vi.resetModules(); vi.clearAllMocks(); invoke.mockReset();
    vi.stubGlobal('navigator', { onLine: true });
    vi.stubGlobal('sessionStorage', { getItem: () => null, removeItem: vi.fn() });
  });
  const profile = { id: 'user-one', active: true, operator: false };

  it('polls with the tag of the state it has and keeps that state when nothing changed', async () => {
    const { portfolio } = await import('../../src/lib/client/portfolio.svelte.ts');
    portfolio.session = { user: { id: 'user-one', email: 'one@example.test' } };
    invoke.mockResolvedValueOnce({ data: { state: empty(), version: 3, profile, history: { snapshots: true, holdings: true }, refresh: { status: 'success', errors: [] }, tag: 'tag-1' }, error: null });
    await portfolio.load();
    expect(invoke).toHaveBeenLastCalledWith('portfolio-api', { body: { action: 'read' } });
    expect(portfolio.history).toEqual({ snapshots: true, holdings: true });
    const shown = portfolio.data;
    invoke.mockResolvedValueOnce({ data: { unchanged: true, refresh: { status: 'partial', errors: [{ source: 'fx', code: 'fx_unavailable' }] } }, error: null });
    await portfolio.load();
    expect(invoke).toHaveBeenLastCalledWith('portfolio-api', { body: { action: 'read', known: 'tag-1' } });
    expect(portfolio.data).toBe(shown);
    expect(portfolio.version).toBe(3);
    expect(portfolio.refreshRuns[0]).toMatchObject({ status: 'partial', error: 'fx: fx unavailable' });
    const changed = empty(); changed.settings.timezone = 'Asia/Bangkok';
    invoke.mockResolvedValueOnce({ data: { state: changed, version: 4, profile, history: { snapshots: true, holdings: true }, tag: 'tag-2' }, error: null });
    await portfolio.load();
    expect(invoke).toHaveBeenLastCalledWith('portfolio-api', { body: { action: 'read', known: 'tag-1' } });
    expect(portfolio.data?.settings.timezone).toBe('Asia/Bangkok');
    invoke.mockResolvedValueOnce({ data: { unchanged: true }, error: null });
    await portfolio.load();
    expect(invoke).toHaveBeenLastCalledWith('portfolio-api', { body: { action: 'read', known: 'tag-2' } });
  });

  it('leaves the state in place when a reply carries the tag it already has, so charts keep their history', async () => {
    const { portfolio } = await import('../../src/lib/client/portfolio.svelte.ts');
    portfolio.session = { user: { id: 'user-one', email: 'one@example.test' } };
    invoke.mockResolvedValueOnce({ data: { state: empty(), version: 3, profile, history: { snapshots: true, holdings: false }, tag: 'tag-1' }, error: null });
    await portfolio.load();
    const shown = portfolio.data;
    invoke.mockResolvedValueOnce({ data: { state: empty(), version: 3, profile, history: { snapshots: true, holdings: false }, refresh: { status: 'complete', errors: [] }, tag: 'tag-1' }, error: null });
    await portfolio.refresh(undefined, 'open');
    expect(portfolio.data).toBe(shown);
    expect(portfolio.refreshRuns[0].status).toBe('complete');
    // A reply without a tag replaces the state and makes the next poll read it in full.
    invoke.mockResolvedValueOnce({ data: { state: empty(), version: 4 }, error: null });
    expect(await portfolio.mutate('save_settings', { settings: empty().settings })).toBe(true);
    expect(portfolio.data).not.toBe(shown);
    invoke.mockResolvedValueOnce({ data: { state: empty(), version: 4 }, error: null });
    await portfolio.load();
    expect(invoke).toHaveBeenLastCalledWith('portfolio-api', { body: { action: 'read' } });
  });

  it('works out what it needs about history from the snapshots of a reply that has no history status', async () => {
    const { portfolio } = await import('../../src/lib/client/portfolio.svelte.ts');
    portfolio.session = { user: { id: 'user-one', email: 'one@example.test' } };
    const state = empty();
    state.snapshots = [{ totalCount: 0 } as Snapshot, { totalCount: 2 } as Snapshot];
    invoke.mockResolvedValueOnce({ data: { state, version: 1, profile }, error: null });
    await portfolio.load();
    expect(portfolio.history).toEqual({ snapshots: true, holdings: true });
  });

  it('reads the overview chart\'s default range together with the portfolio on start and hands it to the first chart', async () => {
    vi.doMock('$app/env', () => ({ browser: true }));
    try {
      vi.stubGlobal('window', { addEventListener: vi.fn(), setInterval: vi.fn() });
      vi.stubGlobal('document', { addEventListener: vi.fn(), hidden: false });
      vi.stubGlobal('location', { hash: '', pathname: '/', search: '' });
      getSession.mockResolvedValueOnce({ data: { session: { user: { id: 'user-one', email: 'one@example.test' } } }, error: null });
      const point = { id: 'early', timestamp: new Date().toISOString(), totalCount: 1 } as Snapshot;
      invoke.mockImplementation(async (_name: string, { body }: { body: Record<string, unknown> }) => ({ error: null,
        data: body.action === 'position_history' ? { snapshots: [], prices: {} } : body.from ? { state: { ...empty(), snapshots: [point] }, version: 1 } : { state: empty(), version: 1, profile, history: { snapshots: true, holdings: true }, tag: 'tag-1' } }));
      const { portfolio } = await import('../../src/lib/client/portfolio.svelte.ts');
      await portfolio.init({ chart: true });
      const [early, read] = invoke.mock.calls.map(([, { body }]) => body).filter(body => body.action === 'read');
      expect(early).toMatchObject({ action: 'read', historyDetails: false });
      expect(Date.parse(early.to) - Date.parse(early.from)).toBe(30 * 86_400_000);
      expect(read).toEqual({ action: 'read' });
      const ranges = () => invoke.mock.calls.filter(([, { body }]) => body.action === 'read' && body.from).length;
      const later = (value: string) => new Date(Date.parse(value) + 2_000).toISOString();
      // A detailed range for an asset chart is not the one read on start.
      await portfolio.loadHistory(later(early.from), later(early.to), true);
      expect(ranges()).toBe(2);
      expect(await portfolio.loadHistory(later(early.from), later(early.to))).toEqual([point]);
      expect(ranges()).toBe(2);
      // It is used once: a chart that reloads after a change reads its range again.
      await portfolio.loadHistory(later(early.from), later(early.to));
      expect(ranges()).toBe(3);
    } finally {
      vi.doMock('$app/env', () => ({ browser: false }));
    }
  });
});

describe('function region', () => {
  beforeEach(() => { vi.resetModules(); vi.clearAllMocks(); vi.stubGlobal('navigator', { onLine: true }); });

  it('runs API calls and agent URLs in the database region when one is configured', async () => {
    vi.doMock('$app/env/public', () => ({ PUBLIC_SUPABASE_URL: 'https://example.supabase.co/', PUBLIC_SUPABASE_ANON_KEY: 'test', PUBLIC_DEMO_MODE: 'false', PUBLIC_SUPABASE_REGION: 'eu-west-1' }));
    try {
      const { portfolio } = await import('../../src/lib/client/portfolio.svelte.ts');
      portfolio.session = { user: { id: 'user-one', email: 'one@example.test' } };
      invoke.mockResolvedValueOnce({ data: { tokens: [] }, error: null });
      await portfolio.loadAgentTokens();
      expect(invoke).toHaveBeenCalledWith('portfolio-api', { body: { action: 'list_agent_tokens' }, region: 'eu-west-1' });
      expect(portfolio.mcpUrl).toBe('https://example.supabase.co/functions/v1/portfolio-api/mcp?forceFunctionRegion=eu-west-1');
      expect(portfolio.mcpUrlWithToken('ptk_abc')).toBe('https://example.supabase.co/functions/v1/portfolio-api/mcp/ptk_abc?forceFunctionRegion=eu-west-1');
    } finally {
      vi.doMock('$app/env/public', () => ({ PUBLIC_SUPABASE_URL: 'https://example.supabase.co', PUBLIC_SUPABASE_ANON_KEY: 'test', PUBLIC_DEMO_MODE: 'false', PUBLIC_SUPABASE_REGION: '' }));
    }
  });

  it('leaves the region to Supabase when none is configured', async () => {
    const { portfolio } = await import('../../src/lib/client/portfolio.svelte.ts');
    expect(portfolio.mcpUrl).toBe('https://example.supabase.co/functions/v1/portfolio-api/mcp');
    expect(portfolio.mcpUrlWithToken('ptk_abc')).toBe('https://example.supabase.co/functions/v1/portfolio-api/mcp/ptk_abc');
  });
});

describe('signed-out visitors', () => {
  type AuthHandler = (event: string, session: { user: { id: string; email: string } } | null) => void;
  const owner = { user: { id: 'user-one', email: 'one@example.test' } };
  const profile = { id: 'user-one', active: true, operator: false };
  let stored: Map<string, string>;

  beforeEach(() => {
    vi.resetModules(); vi.clearAllMocks(); invoke.mockReset(); onAuthStateChange.mockReset();
    vi.doMock('$app/env', () => ({ browser: true }));
    stored = new Map();
    vi.stubGlobal('navigator', { onLine: true });
    vi.stubGlobal('sessionStorage', { getItem: (key: string) => stored.get(key) ?? null, setItem: (key: string, value: string) => stored.set(key, value), removeItem: (key: string) => stored.delete(key) });
    vi.stubGlobal('localStorage', { getItem: () => null });
    vi.stubGlobal('window', { addEventListener: vi.fn(), setInterval: vi.fn() });
    vi.stubGlobal('document', { addEventListener: vi.fn(), hidden: false });
    vi.stubGlobal('location', { hash: '', pathname: '/', search: '' });
    invoke.mockImplementation(async (_name: string, { body }: { body: Record<string, unknown> }) => ({ error: null,
      data: body.action === 'position_history' ? { snapshots: [], prices: {} } : { state: empty(), version: 1, profile, tag: 'tag-1' } }));
  });
  afterEach(() => { vi.doMock('$app/env', () => ({ browser: false })); });

  async function start() {
    getSession.mockResolvedValueOnce({ data: { session: null }, error: null });
    const { portfolio } = await import('../../src/lib/client/portfolio.svelte.ts');
    await portfolio.init();
    return { portfolio, auth: onAuthStateChange.mock.calls[0][0] as AuthHandler };
  }

  it('shows the sample portfolio without calling the cloud project, and keeps changes in this tab', async () => {
    const { portfolio, auth } = await start();
    expect(portfolio.guest).toBe(true);
    expect(portfolio.demo).toBe(true);
    expect(portfolio.loading).toBe(false);
    expect(portfolio.profile).toMatchObject({ active: true, operator: false });
    expect(portfolio.data?.accounts.length).toBeGreaterThan(0);
    expect(portfolio.data?.positions.length).toBeGreaterThan(10);
    expect(portfolio.history).toEqual({ snapshots: true, holdings: true });
    // The change column has a day-by-day month of detailed snapshots to price holdings from.
    const { snapshots } = await portfolio.loadPositionHistory(32);
    expect(snapshots.length).toBeGreaterThanOrEqual(30);
    expect(Date.now() - Date.parse(snapshots[0].timestamp)).toBeGreaterThan(30 * 86_400_000);
    // Supabase reports no session once it has started; the guest stays.
    auth('INITIAL_SESSION', null);
    expect(portfolio.guest).toBe(true);

    const settings = { ...portfolio.data!.settings, timezone: 'Europe/London' };
    expect(await portfolio.mutate('save_settings', { settings })).toBe(true);
    expect(portfolio.data?.settings.timezone).toBe('Europe/London');
    expect(JSON.parse(stored.get('portfolio-guest-demo')!).state.settings.timezone).toBe('Europe/London');
    await portfolio.refresh();
    expect(invoke).not.toHaveBeenCalled();
  });

  it('replaces the sample with the visitor\'s own portfolio on sign-in, and returns to a fresh sample on sign-out', async () => {
    const { portfolio, auth } = await start();
    const sample = portfolio.data!;
    auth('SIGNED_IN', owner);
    expect(portfolio.guest).toBe(false);
    expect(portfolio.demo).toBe(false);
    expect(portfolio.session).toEqual(owner);
    expect(portfolio.data).toBeNull();
    expect(stored.has('portfolio-guest-demo')).toBe(false);
    await vi.waitFor(() => expect(portfolio.profile?.id).toBe('user-one'));
    expect(invoke).toHaveBeenCalledWith('portfolio-api', { body: { action: 'read' } });
    expect(portfolio.data).toEqual(empty());

    signOut.mockImplementationOnce(async () => { auth('SIGNED_OUT', null); return { error: null }; });
    await portfolio.signOut();
    await vi.waitFor(() => expect(portfolio.guest).toBe(true));
    expect(portfolio.demo).toBe(true);
    expect(portfolio.data).not.toBe(sample);
    expect(portfolio.data?.positions.length).toBe(sample.positions.length);
  });

  it('lets a sign-in that finishes while the sample is being built win', async () => {
    onAuthStateChange.mockImplementationOnce((handler: AuthHandler) => { queueMicrotask(() => handler('SIGNED_IN', owner)); });
    const { portfolio } = await start();
    await vi.waitFor(() => expect(portfolio.profile?.id).toBe('user-one'));
    expect(portfolio.guest).toBe(false);
    expect(portfolio.demo).toBe(false);
    expect(portfolio.session).toEqual(owner);
    expect(portfolio.data).toEqual(empty());
  });

  it('starts from the sample this tab already changed', async () => {
    const saved = empty(); saved.accounts.push({ id: 'kept', name: 'Kept account' } as PortfolioData['accounts'][number]);
    stored.set('portfolio-guest-demo', JSON.stringify({ state: saved, version: 3 }));
    const { portfolio } = await start();
    expect(portfolio.guest).toBe(true);
    expect(portfolio.data?.accounts.map(account => account.id)).toEqual(['kept']);
    expect(portfolio.version).toBe(3);
  });
});

describe('transport failures', () => {
  it('turns the function client’s internal errors into what to do next', async () => {
    const { transportFailure } = await import('../../src/lib/client/portfolio.svelte.ts');
    expect(transportFailure({ name: 'FunctionsFetchError', message: 'Failed to send a request to the Edge Function' }).message).toBe('Could not reach the server. Check your connection and try again.');
    expect(transportFailure({ name: 'FunctionsRelayError', message: 'Relay Error invoking the Edge Function' }).message).toMatch(/unavailable right now/);
    expect(transportFailure({ name: 'FunctionsHttpError', message: 'Edge Function returned a non-2xx status code', context: { status: 502 } }).message).toBe('The server could not handle the request (HTTP 502). Try again in a minute.');
    const other = { name: 'Error', message: 'Other' };
    expect(transportFailure(other)).toBe(other);
  });
});
