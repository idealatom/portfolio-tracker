import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Instrument, PortfolioData, Quote, Snapshot } from '../../src/lib/domain/types.ts';

import { demoServer } from '../../src/lib/client/demo.ts';
import { newPosition } from '../../src/lib/domain/records.ts';

const { api } = vi.hoisted(() => ({ api: vi.fn() }));
vi.mock('$app/env', () => ({ browser: false }));
vi.mock('$app/env/public', () => ({ PUBLIC_DEMO_MODE: 'false' }));
/** The server, as the app sees it: `api` receives each request's body and returns the reply's. An `error` reply is not 2xx. */
vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
  const reply = await api(JSON.parse(String(init.body)));
  if (reply instanceof Response) return reply;
  return Response.json(reply ?? null, { status: reply?.error ? reply.error.status ?? 400 : 200 });
});

const empty = (): PortfolioData => ({ accounts: [], positions: [], instruments: [], quotes: [], observations: [], snapshots: [], settings: { timezone: 'UTC', observationStartedAt: null } });

describe('client session and concurrent reads', () => {
  beforeEach(() => {
    vi.resetModules(); vi.clearAllMocks();
    vi.stubGlobal('navigator', { onLine: true });
    vi.stubGlobal('sessionStorage', { getItem: () => null, removeItem: vi.fn() });
  });

  async function signedIn() {
    const { portfolio } = await import('../../src/lib/client/portfolio.svelte.ts');
    portfolio.signedIn = true;
    portfolio.data = empty();
    return portfolio;
  }

  function delayedBody(status = 200) {
    const parsing = Promise.withResolvers<void>();
    const body = Promise.withResolvers<unknown>();
    const response = new Response(null, { status });
    vi.spyOn(response, 'json').mockImplementation(() => { parsing.resolve(); return body.promise; });
    api.mockResolvedValueOnce(response);
    return { parsing: parsing.promise, finish: body.resolve };
  }

  it('does not roll back a successful save when an older read finishes later', async () => {
    const portfolio = await signedIn();
    let finishRead!: (value: unknown) => void;
    api.mockImplementationOnce(() => new Promise((resolve) => { finishRead = resolve; }));
    const read = portfolio.load();
    const updated = empty(); updated.settings.timezone = 'Europe/London';
    api.mockResolvedValueOnce({ state: updated, version: 2 });
    expect(await portfolio.mutate('save_settings', { settings: updated.settings })).toBe(true);
    finishRead({ state: empty(), version: 1 });
    await read;
    expect(portfolio.data?.settings.timezone).toBe('Europe/London');
    expect(portfolio.version).toBe(2);
  });

  it('history requests do not replace current portfolio state or each other', async () => {
    const portfolio = await signedIn();
    portfolio.version = 4;
    const historical = empty(); historical.settings.timezone = 'Europe/Paris';
    api.mockResolvedValueOnce({ state: historical, version: 3 });
    expect(await portfolio.loadHistory('2020-01-01T00:00:00Z', undefined, true)).toEqual([]);
    expect(api).toHaveBeenCalledWith({ action: 'read', from: '2020-01-01T00:00:00Z', historyDetails: true });
    expect(portfolio.data?.settings.timezone).toBe('UTC');
    expect(portfolio.version).toBe(4);
  });

  it('shares one change-column history between views and shorter periods, and retries after a failure', async () => {
    const portfolio = await signedIn();
    const history = { snapshots: [{ timestamp: '2026-11-13T00:10:00Z', items: [] }], prices: { eth: [[1794614400, '2000']] } };
    api.mockResolvedValueOnce(history);
    const before = Date.now();
    const [first, second] = await Promise.all([portfolio.loadPositionHistory(9), portfolio.loadPositionHistory(9)]);
    expect(first).toEqual(history);
    expect(second).toBe(first);
    expect(api).toHaveBeenCalledTimes(1);
    const body = api.mock.calls[0][0] as { action: string; from: string };
    expect(body.action).toBe('position_history');
    expect(before - Date.parse(body.from)).toBeGreaterThanOrEqual(9 * 86_400_000 - 1000);
    expect(await portfolio.loadPositionHistory(3)).toBe(first);
    expect(api).toHaveBeenCalledTimes(1);

    api.mockResolvedValueOnce({ error: { code: 'DATABASE_ERROR', message: 'Down' } });
    await expect(portfolio.loadPositionHistory(32)).rejects.toThrow('Down');
    api.mockResolvedValueOnce({ snapshots: [], prices: {} });
    expect(await portfolio.loadPositionHistory(32)).toEqual({ snapshots: [], prices: {} });
    expect(api).toHaveBeenCalledTimes(3);
  });

  it.each(['deferred', 'running', 'partial', 'complete'])('reports the actual refresh outcome (%s) without changing confirmation dates', async (status) => {
    const portfolio = await signedIn();
    const refreshed = empty();
    refreshed.observations.push({ id: 'observation', ownerId: 'user-one', accountId: 'wallet', positionId: null, source: 'debank', observedAt: '2026-10-09T18:46:00Z', fetchedAt: '2026-10-09T18:46:00Z', sourceAge: 'just now', parserVersion: '1', totalValueUsd: '100', detailComplete: true });
    api.mockResolvedValueOnce({ state: refreshed, version: 1, refresh: { status, nextAvailableAt: '2026-10-10T00:46:00Z' } });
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
    api.mockResolvedValueOnce({ error: { message: 'Service unavailable.' } }).mockResolvedValueOnce({ error: { message: 'Service unavailable.' } });
    await portfolio.load();
    await portfolio.load();
    expect(toasts.items).toEqual([expect.objectContaining({ kind: 'error', key: 'load', message: 'Service unavailable.', duration: 0, action: expect.objectContaining({ label: 'Try again' }) })]);
    api.mockResolvedValueOnce({ state: empty(), version: 1 });
    await portfolio.load();
    expect(toasts.items).toEqual([]);
  });

  it('signs in with the password and shows the portfolio the server answers with', async () => {
    const { portfolio } = await import('../../src/lib/client/portfolio.svelte.ts');
    api.mockResolvedValueOnce({ error: { code: 'WRONG_PASSWORD', message: 'Wrong password.' } });
    expect(await portfolio.signIn('guess')).toBe(false);
    expect(portfolio.signedIn).toBe(false);
    expect(portfolio.error).toBe('Wrong password.');
    api.mockResolvedValueOnce({ state: empty(), version: 2, profile: { id: 'user-one' } });
    api.mockResolvedValueOnce({ state: empty(), version: 2, refresh: { status: 'complete', errors: [] } });
    expect(await portfolio.signIn('correct horse battery')).toBe(true);
    expect(api.mock.calls[1][0]).toEqual({ action: 'sign_in', password: 'correct horse battery' });
    expect(portfolio.signedIn).toBe(true);
    expect(portfolio.profile).toEqual({ id: 'user-one' });
    expect(portfolio.version).toBe(2);
    expect(portfolio.error).toBe('');
  });

  it('signs out this browser, or every browser, and discards an old in-flight response', async () => {
    const portfolio = await signedIn();
    let finishRead!: (value: unknown) => void;
    api.mockImplementationOnce(() => new Promise((resolve) => { finishRead = resolve; }));
    const read = portfolio.load();
    api.mockResolvedValueOnce({ signedOut: true });
    await portfolio.signOut();
    finishRead({ state: empty(), version: 1 });
    await read;
    expect(api).toHaveBeenLastCalledWith({ action: 'sign_out' });
    expect(portfolio.data).toBeNull();
    expect(portfolio.signedIn).toBe(false);
    const again = await signedIn();
    api.mockResolvedValueOnce({ signedOut: true });
    await again.signOut(true);
    expect(api).toHaveBeenLastCalledWith({ action: 'sign_out_everywhere' });
  });

  it('stays signed in and says so when signing out fails', async () => {
    const portfolio = await signedIn();
    api.mockResolvedValueOnce({ error: { code: 'SERVICE_UNAVAILABLE', message: 'Unable to sign out.', status: 503 } });
    await expect(portfolio.signOut()).rejects.toThrow('Unable to sign out.');
    expect(portfolio.signedIn).toBe(true);
    expect(portfolio.data).not.toBeNull();
    expect(portfolio.error).toBe('Unable to sign out.');
  });

  it('keeps the new session when an old response body finishes after signing back in', async () => {
    const portfolio = await signedIn();
    const old = delayedBody(401);
    const read = portfolio.load();
    await old.parsing;
    api.mockResolvedValueOnce({ signedOut: true });
    await portfolio.signOut();
    api.mockResolvedValueOnce({ state: empty(), version: 3 }).mockResolvedValueOnce({ state: empty(), version: 3 });
    expect(await portfolio.signIn('correct horse battery')).toBe(true);
    old.finish({ error: { code: 'UNAUTHORIZED' } });
    await read;
    expect(portfolio.signedIn).toBe(true);
    expect(portfolio.version).toBe(3);
  });

  it('discards an unfinished export when the user signs out', async () => {
    const portfolio = await signedIn();
    const download = vi.spyOn(URL, 'createObjectURL');
    try {
      const old = delayedBody();
      const exporting = portfolio.exportJson();
      await old.parsing;
      api.mockResolvedValueOnce({ signedOut: true });
      await portfolio.signOut();
      old.finish({ backup: '{}' });
      expect(await exporting).toBe(false);
      expect(download).not.toHaveBeenCalled();
      expect(portfolio.error).toBe('');
    } finally { download.mockRestore(); }
  });

  it('can sign back in while an old backup file is still being read', async () => {
    const portfolio = await signedIn();
    const file = new File(['{}'], 'backup.json');
    const text = Promise.withResolvers<string>();
    vi.spyOn(file, 'text').mockReturnValue(text.promise);
    const preview = portfolio.previewImport(file);
    api.mockResolvedValueOnce({ signedOut: true });
    await portfolio.signOut();
    expect(portfolio.busy).toBe(false);
    const login = delayedBody();
    const signingIn = portfolio.signIn('correct horse battery');
    await login.parsing;
    text.resolve('{}');
    expect(await preview).toBe(false);
    expect(portfolio.busy).toBe(true);
    expect(api.mock.calls.map(([body]) => body.action)).toEqual(['sign_out', 'sign_in']);
    api.mockResolvedValueOnce({ state: empty(), version: 1 });
    login.finish({ state: empty(), version: 1 });
    expect(await signingIn).toBe(true);
    expect(portfolio.importPreview).toBeNull();
  });

  it('returns to the sign-in page, without an error toast, when the server no longer knows the session', async () => {
    const portfolio = await signedIn();
    const { toasts } = await import('../../src/lib/client/toasts.svelte.ts');
    portfolio.version = 8;
    api.mockResolvedValueOnce({ error: { code: 'UNAUTHORIZED', message: 'Sign in to continue.', status: 401 } });
    await portfolio.load();
    expect(portfolio.signedIn).toBe(false);
    expect(portfolio.data).toBeNull();
    expect(portfolio.version).toBe(0);
    expect(toasts.items).toEqual([]);
  });

  it('retains the fresher quote when requests finish out of order', async () => {
    const portfolio = await signedIn();
    const instrument: Instrument = { id: 'yahoo:AAPL', symbol: 'AAPL', name: 'Apple', assetType: 'equity', currency: 'USD', quoteUnitFactor: '1', provider: 'yahoo', providerId: 'AAPL', exchange: 'NMS', isin: null, chainId: null, contractAddress: null, native: false, iconUrl: null };
    const quote: Quote = { id: instrument.id, instrumentId: instrument.id, price: '100', currency: 'USD', kind: 'delayed', source: 'Yahoo Finance', observedAt: '2026-10-09T10:00:00Z', fetchedAt: '2026-10-09T10:00:00Z', dataDate: null, stale: false };
    let older!: (value: unknown) => void;
    let newer!: (value: unknown) => void;
    api.mockImplementationOnce(() => new Promise(resolve => older = resolve)).mockImplementationOnce(() => new Promise(resolve => newer = resolve));
    const first = portfolio.loadStock('AAPL');
    const second = portfolio.loadStock('AAPL');
    newer({ instrument, quote: { ...quote, price: '110', observedAt: '2026-10-09T11:00:00Z' } });
    await second;
    older({ instrument, quote });
    await first;
    expect(portfolio.data?.quotes).toHaveLength(1);
    expect(portfolio.data?.quotes[0]).toMatchObject({ price: '110', observedAt: '2026-10-09T11:00:00Z' });
    expect(portfolio.data?.instruments).toHaveLength(1);
  });
});

describe('reading the current state', () => {
  beforeEach(() => {
    vi.resetModules(); vi.clearAllMocks(); api.mockReset();
    vi.stubGlobal('navigator', { onLine: true });
    vi.stubGlobal('sessionStorage', { getItem: () => null, removeItem: vi.fn() });
  });
  const profile = { id: 'user-one' };

  it('shares a pending read, ignores a reply after a newer state arrives and clears a prior error', async () => {
    const { portfolio } = await import('../../src/lib/client/portfolio.svelte.ts');
    const { toasts } = await import('../../src/lib/client/toasts.svelte.ts');
    portfolio.signedIn = true;
    api.mockResolvedValueOnce({ error: { message: 'Temporary error' } });
    await portfolio.load();
    expect(toasts.items).toHaveLength(1);

    const pending = Promise.withResolvers<unknown>();
    api.mockReturnValueOnce(pending.promise);
    const reads = [portfolio.load(), portfolio.load(), portfolio.load()];
    expect(api).toHaveBeenCalledTimes(2);
    const saved = empty();
    saved.settings.timezone = 'Europe/Paris';
    api.mockResolvedValueOnce({ state: saved, version: 0, tag: 'saved' });
    await portfolio.mutate('save_settings', { settings: saved.settings });
    api.mockResolvedValueOnce({ unchanged: true });
    pending.resolve({ state: empty(), version: 0, tag: 'old' });
    await Promise.all(reads);

    expect(portfolio.data?.settings.timezone).toBe('Europe/Paris');
    expect(toasts.items).toHaveLength(0);
    api.mockResolvedValueOnce({ unchanged: true });
    await portfolio.load();
    expect(api).toHaveBeenLastCalledWith({ action: 'read', known: 'saved' });
  });

  it('accepts a delayed poll with a higher version than the completed edit directly', async () => {
    const { portfolio } = await import('../../src/lib/client/portfolio.svelte.ts');
    portfolio.signedIn = true;
    const pending = Promise.withResolvers<unknown>();
    api.mockReturnValueOnce(pending.promise);
    const poll = portfolio.load();
    const saved = empty();
    saved.settings.timezone = 'Europe/Paris';
    api.mockResolvedValueOnce({ state: saved, version: 1, tag: 'saved' });
    expect(await portfolio.saveSettings(saved.settings)).toBe(true);
    const next = { ...saved, settings: { ...saved.settings, timeFormat: '24h' } };
    pending.resolve({ state: next, version: 2, tag: 'newer' });
    await poll;
    expect(portfolio.data).toEqual(next);
    expect(portfolio.version).toBe(2);
    expect(api).toHaveBeenCalledTimes(2);
  });

  it.each(['save first', 'poll first'])('rechecks competing snapshots at the same version (%s)', async (order) => {
    const { portfolio } = await import('../../src/lib/client/portfolio.svelte.ts');
    portfolio.signedIn = true;
    const saved = empty();
    saved.settings.timezone = 'Europe/Paris';
    const quote: Quote = { id: 'fx:EUR', instrumentId: null, currency: 'EUR', price: '1.1', kind: 'fx', source: 'FX',
      observedAt: '2026-11-01T10:00:00Z', fetchedAt: '2026-11-01T10:00:00Z', dataDate: null, stale: false };
    saved.quotes = [quote];
    const latest = { ...saved, quotes: [{ ...quote, price: '1.2', observedAt: '2026-11-01T11:00:00Z' }] };
    const savedReply = { state: saved, tag: 'saved', version: 1 };
    const latestReply = { state: latest, tag: 'latest', version: 1 };
    const read = Promise.withResolvers<unknown>();
    const edit = Promise.withResolvers<unknown>();
    const recheck = Promise.withResolvers<unknown>();
    api.mockReturnValueOnce(read.promise).mockReturnValueOnce(edit.promise).mockReturnValueOnce(recheck.promise);
    const poll = portfolio.load();
    const save = portfolio.saveSettings(saved.settings);
    if (order === 'poll first') {
      read.resolve(latestReply);
      await poll;
      edit.resolve(savedReply);
    } else {
      edit.resolve(savedReply);
      await save;
      read.resolve(latestReply);
    }
    const known = order === 'poll first' ? 'latest' : 'saved';
    await vi.waitFor(() => expect(api).toHaveBeenLastCalledWith({ action: 'read', known }));
    expect(portfolio.data?.quotes[0].price).toBe(order === 'poll first' ? '1.2' : '1.1');
    const refresh = { status: 'complete' };
    recheck.resolve(order === 'poll first' ? { unchanged: true, refresh } : { ...latestReply, refresh });
    expect(await save).toBe(true);
    await poll;
    expect(portfolio.data).toEqual(latest);
    expect(portfolio.lastRefresh?.status).toBe('complete');
    expect(api).toHaveBeenCalledTimes(3);
  });

  it('allows a retry after a hanging read times out', async () => {
    const { portfolio } = await import('../../src/lib/client/portfolio.svelte.ts');
    portfolio.signedIn = true;
    const timeout = new AbortController();
    const deadline = vi.spyOn(AbortSignal, 'timeout').mockReturnValueOnce(timeout.signal);
    const fetchWithHang = vi.spyOn(globalThis, 'fetch').mockImplementationOnce((_url, init) =>
      new Promise((_resolve, reject) => init?.signal?.addEventListener('abort', () => reject(init.signal?.reason))));
    try {
      const read = portfolio.load();
      timeout.abort();
      await read;
      expect(portfolio.error).toContain('too long');
      api.mockResolvedValueOnce({ state: empty(), version: 1, tag: 'recovered' });
      await portfolio.load();
      expect(portfolio.data).toEqual(empty());
      expect(portfolio.error).toBe('');
    } finally {
      fetchWithHang.mockRestore();
      deadline.mockRestore();
    }
  });

  it('frees the app after a save times out and says the change may have been saved', async () => {
    const { portfolio } = await import('../../src/lib/client/portfolio.svelte.ts');
    portfolio.signedIn = true;
    const timeout = new AbortController();
    const deadline = vi.spyOn(AbortSignal, 'timeout').mockReturnValueOnce(timeout.signal);
    const fetchWithHang = vi.spyOn(globalThis, 'fetch').mockImplementationOnce((_url, init) =>
      new Promise((_resolve, reject) => init?.signal?.addEventListener('abort', () => reject(init.signal?.reason))));
    try {
      const save = portfolio.saveSettings(empty().settings);
      expect(portfolio.busy).toBe(true);
      timeout.abort();
      expect(await save).toBe(false);
      expect(portfolio.error).toContain('may still have been saved');
      expect(portfolio.busy).toBe(false);
      api.mockResolvedValueOnce({ state: empty(), version: 1, tag: 'saved' });
      await portfolio.load();
      expect(portfolio.version).toBe(1);
    } finally {
      fetchWithHang.mockRestore();
      deadline.mockRestore();
    }
  });

  it('keeps the refresh status of an edit over an unchanged reply to the tag it replaced', async () => {
    const { portfolio } = await import('../../src/lib/client/portfolio.svelte.ts');
    portfolio.signedIn = true;
    api.mockResolvedValueOnce({ state: empty(), version: 1, tag: 'before' });
    await portfolio.load();
    const pending = Promise.withResolvers<unknown>();
    api.mockReturnValueOnce(pending.promise);
    const poll = portfolio.load();
    api.mockResolvedValueOnce({ state: empty(), version: 2, tag: 'after', refresh: { status: 'complete' } });
    expect(await portfolio.refresh()).toBe(true);
    pending.resolve({ unchanged: true, refresh: { status: 'running' } });
    await poll;
    expect(portfolio.lastRefresh?.status).toBe('complete');
    expect(portfolio.version).toBe(2);
  });

  it('polls with the tag of the state it has and keeps that state when nothing changed', async () => {
    const { portfolio } = await import('../../src/lib/client/portfolio.svelte.ts');
    portfolio.signedIn = true;
    api.mockResolvedValueOnce({ state: empty(), version: 3, profile, history: { snapshots: true, holdings: true }, refresh: { status: 'success', errors: [] }, tag: 'tag-1' });
    await portfolio.load();
    expect(api).toHaveBeenLastCalledWith({ action: 'read' });
    expect(portfolio.history).toEqual({ snapshots: true, holdings: true });
    const shown = portfolio.data;
    api.mockResolvedValueOnce({ unchanged: true, refresh: { status: 'partial', errors: [{ source: 'fx', code: 'fx_unavailable' }] } });
    await portfolio.load();
    expect(api).toHaveBeenLastCalledWith({ action: 'read', known: 'tag-1' });
    expect(portfolio.data).toBe(shown);
    expect(portfolio.version).toBe(3);
    expect(portfolio.lastRefresh).toMatchObject({ status: 'partial', error: 'fx: fx unavailable' });
    const changed = empty(); changed.settings.timezone = 'Asia/Bangkok';
    api.mockResolvedValueOnce({ state: changed, version: 4, profile, history: { snapshots: true, holdings: true }, tag: 'tag-2' });
    await portfolio.load();
    expect(api).toHaveBeenLastCalledWith({ action: 'read', known: 'tag-1' });
    expect(portfolio.data?.settings.timezone).toBe('Asia/Bangkok');
    api.mockResolvedValueOnce({ unchanged: true });
    await portfolio.load();
    expect(api).toHaveBeenLastCalledWith({ action: 'read', known: 'tag-2' });
  });

  it('leaves the state in place when a reply carries the tag it already has, so charts keep their history', async () => {
    const { portfolio } = await import('../../src/lib/client/portfolio.svelte.ts');
    portfolio.signedIn = true;
    api.mockResolvedValueOnce({ state: empty(), version: 3, profile, history: { snapshots: true, holdings: false }, tag: 'tag-1' });
    await portfolio.load();
    const shown = portfolio.data;
    api.mockResolvedValueOnce({ state: empty(), version: 3, profile, history: { snapshots: true, holdings: false }, refresh: { status: 'complete', errors: [] }, tag: 'tag-1' });
    await portfolio.refresh(undefined, 'open');
    expect(portfolio.data).toBe(shown);
    expect(portfolio.lastRefresh?.status).toBe('complete');
    // A reply without a tag replaces the state and makes the next poll read it in full.
    api.mockResolvedValueOnce({ state: empty(), version: 4 });
    expect(await portfolio.mutate('save_settings', { settings: empty().settings })).toBe(true);
    expect(portfolio.data).not.toBe(shown);
    api.mockResolvedValueOnce({ state: empty(), version: 4 });
    await portfolio.load();
    expect(api).toHaveBeenLastCalledWith({ action: 'read' });
  });

  it('works out what it needs about history from the snapshots of a reply that has no history status', async () => {
    const { portfolio } = await import('../../src/lib/client/portfolio.svelte.ts');
    portfolio.signedIn = true;
    const state = empty();
    state.snapshots = [{ totalCount: 0 } as Snapshot, { totalCount: 2 } as Snapshot];
    api.mockResolvedValueOnce({ state, version: 1, profile });
    await portfolio.load();
    expect(portfolio.history).toEqual({ snapshots: true, holdings: true });
  });

  it('reads the overview chart\'s default range together with the portfolio on start and hands it to the first chart', async () => {
    vi.doMock('$app/env', () => ({ browser: true }));
    try {
      vi.stubGlobal('window', { addEventListener: vi.fn(), setInterval: vi.fn() });
      vi.stubGlobal('document', { addEventListener: vi.fn(), hidden: false });
      vi.stubGlobal('location', { hash: '', pathname: '/', search: '', hostname: 'portfolio.example', origin: 'https://portfolio.example' });
      const point = { id: 'early', timestamp: new Date().toISOString(), totalCount: 1 } as Snapshot;
      api.mockImplementation(async (body: Record<string, unknown>) =>
        body.action === 'position_history' ? { snapshots: [], prices: {} } : body.from ? { state: { ...empty(), snapshots: [point] }, version: 1 } : { state: empty(), version: 1, profile, history: { snapshots: true, holdings: true }, tag: 'tag-1' });
      const { portfolio } = await import('../../src/lib/client/portfolio.svelte.ts');
      await portfolio.init({ chart: true });
      const [early, read] = api.mock.calls.map(([body]) => body).filter(body => body.action === 'read');
      expect(early).toMatchObject({ action: 'read', historyDetails: false });
      expect(Date.parse(early.to) - Date.parse(early.from)).toBe(30 * 86_400_000);
      expect(read).toEqual({ action: 'read' });
      const ranges = () => api.mock.calls.filter(([body]) => body.action === 'read' && body.from).length;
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

describe('agent endpoint', () => {
  beforeEach(() => { vi.resetModules(); vi.clearAllMocks(); vi.stubGlobal('navigator', { onLine: true }); });

  it('offers agents the MCP endpoint of the address the app is opened at', async () => {
    vi.doMock('$app/env', () => ({ browser: true }));
    try {
      vi.stubGlobal('location', { hostname: 'portfolio.example', origin: 'https://portfolio.example' });
      const { portfolio } = await import('../../src/lib/client/portfolio.svelte.ts');
      expect(portfolio.mcpUrl).toBe('https://portfolio.example/mcp');
      expect(portfolio.mcpUrlWithToken('ptk_abc')).toBe('https://portfolio.example/mcp/ptk_abc');
    } finally {
      vi.doMock('$app/env', () => ({ browser: false }));
    }
  });
});

describe('transport failures', () => {
  beforeEach(() => { vi.resetModules(); vi.clearAllMocks(); api.mockReset(); vi.stubGlobal('navigator', { onLine: true }); });

  it('says what to do when the server cannot be reached or answers without a message', async () => {
    const { portfolio, transportFailure } = await import('../../src/lib/client/portfolio.svelte.ts');
    expect(transportFailure().message).toBe('Could not reach the server. Check your connection and try again.');
    expect(transportFailure(502).message).toBe('The server could not handle the request (HTTP 502). Try again in a minute.');
    portfolio.signedIn = true;
    api.mockRejectedValueOnce(new TypeError('fetch failed'));
    await expect(portfolio.loadHistory('2020-01-01T00:00:00Z')).rejects.toMatchObject({ code: 'NETWORK_ERROR', message: 'Could not reach the server. Check your connection and try again.' });
  });
});

it('keeps captured demo history after a change of direction or fees, including an explicitly unvalued entry', async () => {
  const state = empty();
  const at = '2020-01-01T00:00:00.000Z', positionId = 'position';
  const position = newPosition({ id: positionId, ownerId: 'owner', accountId: 'account', name: 'Loan', direction: 'liability', observedAt: at });
  state.positions.push(position);
  let stored = JSON.stringify({ state, version: 1 });
  vi.stubGlobal('sessionStorage', { getItem: () => stored, setItem: (_key: string, next: string) => { stored = next; } });
  const entry = await demoServer()('save_holding_history', { positionId, at, quantity: '4' });
  expect(entry.points[0]).toMatchObject({ unitPriceUsd: '1', valueUsd: '-4' });
  const saved = JSON.parse(stored);
  Object.assign(saved.state.positions[0], { direction: 'asset', feePercent: '2' });
  stored = JSON.stringify(saved);
  const later = await demoServer()('save_holding_history', { positionId, at: '2020-02-01T00:00:00.000Z', quantity: '5' });
  expect(later.points.map((p: { valueUsd: string | null }) => p.valueUsd)).toEqual(['-4', null]);
  const changed = JSON.parse(stored);
  delete changed.state.positions[0].feePercent;
  stored = JSON.stringify(changed);
  expect((await demoServer()('holding_history', { positionId })).points).toEqual(later.points);
});
