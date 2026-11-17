import { afterEach, expect, it, vi } from 'vitest';
import { flushSync } from 'svelte';
import type { PortfolioData } from '../../src/lib/domain/types.ts';

const { evaluate } = vi.hoisted(() => ({ evaluate: vi.fn() }));
vi.mock('$app/env', () => ({ browser: false }));
vi.mock('$app/env/public', () => ({ PUBLIC_SUPABASE_URL: '', PUBLIC_SUPABASE_ANON_KEY: '', PUBLIC_DEMO_MODE: 'false', PUBLIC_SUPABASE_REGION: '' }));
vi.mock('../../src/lib/domain/index.ts', async (original) => {
  const domain = await original<typeof import('../../src/lib/domain/index.ts')>();
  evaluate.mockImplementation(domain.evaluatePortfolio);
  return { ...domain, evaluatePortfolio: evaluate };
});

const empty = (timezone = 'UTC'): PortfolioData => ({ accounts: [], positions: [], instruments: [], quotes: [], observations: [], snapshots: [], settings: { timezone, observationStartedAt: null } });

afterEach(() => { vi.useRealTimers(); });

// Each view reads the valuation many times while it renders; valuing the whole portfolio on every read made switching
// views take seconds on a large portfolio.
it('values the portfolio once for every view until its data or the minute changes', async () => {
  vi.useFakeTimers({ now: new Date('2026-11-17T12:00:00Z') });
  const { portfolio } = await import('../../src/lib/client/portfolio.svelte.ts');
  portfolio.data = empty();
  const views: unknown[] = [];
  const stop = $effect.root(() => {
    for (let view = 0; view < 3; view++) $effect(() => { views[view] = portfolio.valuation; });
  });
  try {
    flushSync();
    expect(evaluate).toHaveBeenCalledTimes(1);
    expect(views).toHaveLength(3);
    expect(views[0]).not.toBeNull();
    expect(new Set(views)).toEqual(new Set([portfolio.valuation]));

    portfolio.data = empty('Europe/London');
    flushSync();
    expect(evaluate).toHaveBeenCalledTimes(2);
    expect(new Set(views)).toEqual(new Set([portfolio.valuation]));

    await vi.advanceTimersByTimeAsync(60_000);
    flushSync();
    expect(evaluate).toHaveBeenCalledTimes(3);
    expect(evaluate).toHaveBeenLastCalledWith(expect.anything(), '2026-11-17T12:01:00.000Z');
    expect(new Set(views)).toEqual(new Set([portfolio.valuation]));
  } finally { stop(); }
});
