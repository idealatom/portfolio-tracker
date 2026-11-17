import type { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openTestDatabase } from './harness.ts';

const A = '00000000-0000-4000-8000-000000000001';
let db: PGlite;

type Row = Record<string, unknown>;
const wallet = (index: number): Row => ({ id: `00000000-0000-4000-8000-0000000001${String(index).padStart(2, '0')}`, ownerId: A, name: `Wallet ${index}`, kind: 'evm', address: `0x${String(index).padStart(40, '0')}`, valuationMode: 'detailed', source: 'debank', totalValueUsd: null, totalObservedAt: null, observationId: null, detailComplete: false, stale: true, archived: false, version: 1 });
const snapshot = { id: '00000000-0000-4000-8000-000000000301', ownerId: A, timestamp: '2026-11-01T00:00:00Z', reason: 'manual', idempotencyKey: 'wallets', calculationVersion: '1', carryOnly: false, detailed: false, valueUsd: '0', quality: 'complete', valuedCount: 0, totalCount: 0, assetsUsd: '0', liabilitiesUsd: '0', compositionKey: 'test', latestObservedAt: '2026-11-01T00:00:00Z', items: [] };
const reserve = async (accountId: unknown, dailyLimit: number | null) => {
  const run = (await db.query<{ run: { runId: string; leaseToken: string } }>("select acquire_refresh($1,'cron') run", [A])).rows[0].run;
  const result = (await db.query<{ result: { status: string; reason?: string; remainingSeconds: number | null } }>('select reserve_browser_attempt($1,$2,$3,$4) result', [run.runId, run.leaseToken, accountId, dailyLimit])).rows[0].result;
  // Free the refresh lease and the one-browser-at-a-time lease for the next attempt.
  await db.query('select finish_refresh($1,$2,$3)', [run.runId, run.leaseToken, 'success']);
  await db.exec("update refresh_runs set started_at=started_at-interval '2 minutes'; update browser_executor set lease_until=now(), next_allowed_at=now() where singleton;");
  return result;
};

describe('the browser a server reads wallets with', () => {
  beforeAll(async () => { db = await openTestDatabase([A]); }, 30_000);
  afterAll(async () => { await db?.close(); });

  it('stores as many syncing wallets as the server lets through', async () => {
    const accounts = Array.from({ length: 14 }, (_, index) => wallet(index + 1));
    await db.query('select commit_portfolio($1,$2,$3,$4::jsonb,$5::jsonb,$6)', [A, 0, 'wallets', JSON.stringify({ accounts, positions: [] }), JSON.stringify(snapshot), 'manual']);
    expect((await db.query<{ count: number }>('select count(*)::int count from accounts')).rows[0].count).toBe(14);
  });

  it('applies a daily allowance only when the server names one', async () => {
    // Nine attempts of 45 seconds use 405 of a metered browser's 420 seconds.
    for (let index = 1; index <= 9; index++) expect(await reserve(wallet(index).id, 420)).toMatchObject({ status: 'acquired', remainingSeconds: 420 - 45 * index });
    expect(await reserve(wallet(10).id, 420)).toMatchObject({ status: 'deferred', reason: 'daily_budget' });
    // The operator's own browser has none: the same wallet is read, and the next ones after it.
    for (let index = 10; index <= 14; index++) expect(await reserve(wallet(index).id, null)).toEqual(expect.objectContaining({ status: 'acquired', remainingSeconds: null }));
    const status = (await db.query<{ status: { browser: { chargedSeconds: number; syncs: number } } }>('select get_system_status() status')).rows[0].status;
    expect(status.browser).toMatchObject({ chargedSeconds: 630, syncs: 14 });
  });
});
