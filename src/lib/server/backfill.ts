import { identity, networks, validSeries, type BalanceSeries, type ScanResult } from '../domain/backfill.ts';
import { isIsoDay, isUuid } from '../domain/validation.ts';
import { RequestError } from '../shared/operations.ts';
import type { Database } from './database.ts';
import { withBudget } from './http.ts';
import { scanBalances, priceSeries, type ScanInput } from './wallet-scan.ts';
import type { Account } from '../domain/types.ts';

export function backfillActions(rpc: Database) {
  return async (ownerId: string, input: Record<string, unknown>) => {
    const action = String(input.action).slice('wallet_backfill_'.length);
    if (
      (input.accountId != null && !isUuid(input.accountId)) ||
      (['apply', 'undo', 'cancel'].includes(action) && !isUuid(input.run))
    )
      throw new RequestError('INVALID_REQUEST', 'Choose a wallet or preview.');
    if (input.from && (!isIsoDay(input.from) || Date.parse(input.from) > Date.now() || Date.parse(input.from) < 0))
      throw new RequestError('INVALID_REQUEST', 'Choose a valid start date in the past.');
    const result = await rpc('wallet_backfill', {
      p_owner_id: ownerId,
      p_action: action,
      p_account: input.accountId,
      p_run: action === 'start' ? crypto.randomUUID() : isUuid(input.run) ? input.run : undefined,
      p_chains: networks,
      p_start: input.from ? Date.parse(String(input.from)) / 1000 : 0
    });
    return action === 'read' ? { series: result } : { reports: result };
  };
}

export function report({ series, gaps }: ScanResult) {
  return {
    assets: series.length,
    details: series.map((s) => s.symbol + ' · ' + s.source + ' · ' + s.prices.length + ' prices'),
    events: series.reduce((n, s) => n + s.events.length, 0),
    first: series.length ? Math.min(...series.map((s) => s.events[0][0])) : null,
    unpriced: series.filter((s) => !s.prices.length).length,
    gaps: [...new Set(gaps)]
  };
}

/** Never drop good history on a partial rescan, a shorter date range or a quote outage. */
export function mergeSeries(saved: BalanceSeries[], fresh: BalanceSeries[], from = 0) {
  const combined = new Map(saved.map((s) => [identity(s), s]));
  for (const s of fresh) {
    const old = combined.get(identity(s));
    if (!old) {
      combined.set(identity(s), s);
      continue;
    }
    if (s.sampled && !old.sampled) continue;
    // An interrupted reverse scan can only vouch for the suffix it returned.
    const start = Math.max(from, s.events[0][0]);
    const prior = old.events.filter(([at]) => at < s.until && (s.sampled || (!old.sampled && at < start)));
    combined.set(identity(s), {
      ...s,
      events: [...new Map([...prior, ...s.events])].sort(([a], [b]) => a - b),
      prices: [...new Map([...old.prices, ...s.prices])].filter(([t]) => t < s.until).sort(([a], [b]) => a - b)
    });
  }
  return [...combined.values()];
}

type Job = ScanInput & { account: Account; chain: string; active: BalanceSeries[] };
/** One leased network at a time. A process restart leaves only the interrupted network to retry. */
export function backfillWorker(rpc: Database, transport: typeof fetch, esplora?: string) {
  let running = false;
  return async () => {
    if (running) return;
    running = true;
    try {
      const lease = crypto.randomUUID();
      const job = await rpc<Job | null>('claim_wallet_backfill', { p_lease: lease });
      if (!job) return;
      let result: ScanResult = { series: [], gaps: [] };
      let retry = false;
      if (!job.until || job.account.archived || job.account.source !== (job.chain === 'btc' ? 'bitcoin' : 'debank')) {
        result.gaps.push('A first wallet sync is required');
      } else if ((job.start ?? 0) >= job.until) {
        result.gaps.push('Already tracked in this range');
      } else {
        try {
          result = await scanBalances(job, job.chain, transport, esplora);
          const limited = withBudget(transport, 140_000);
          for (const row of result.series) {
            const prior = job.active.find((saved) => identity(saved) === identity(row));
            if (prior) row.prices = prior.prices;
            if (!(await priceSeries(row, limited))) result.gaps.push('Missing historical prices');
          }
          if (!result.series.every(validSeries)) throw new Error('Invalid history');
          retry = !result.series.length && result.gaps.some((g) => /unavailable|limited|incomplete/.test(g));
        } catch {
          result = { series: [], gaps: ['History unavailable or incomplete'] };
          retry = true;
        }
      }
      const draft = result.series.length ? mergeSeries(job.active, result.series, job.start) : [];
      await rpc('finish_wallet_backfill', {
        p_lease: lease,
        p_report: report(draft.length ? { ...result, series: draft } : result),
        p_series: draft,
        p_retry: retry
      });
    } finally {
      running = false;
    }
  };
}
