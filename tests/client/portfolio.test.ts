import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Instrument, PortfolioData, Quote } from '../../src/lib/domain/types.ts';

const { invoke, signOut } = vi.hoisted(() => ({ invoke: vi.fn(), signOut: vi.fn() }));
vi.mock('$app/env', () => ({ browser: false }));
vi.mock('$app/env/public', () => ({ PUBLIC_SUPABASE_URL: 'https://example.supabase.co', PUBLIC_SUPABASE_ANON_KEY: 'test', PUBLIC_DEMO_MODE: 'false', PUBLIC_SUPABASE_REGION: '' }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => ({ functions: { invoke }, auth: { signOut } }) }));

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
