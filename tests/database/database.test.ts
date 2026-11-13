import { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openTestDatabase } from './harness';

const A = '00000000-0000-4000-8000-000000000001';
const B = '00000000-0000-4000-8000-000000000002';
const INACTIVE = '00000000-0000-4000-8000-000000000003';
const ACCOUNT = '00000000-0000-4000-8000-000000000011';
const POSITION = '00000000-0000-4000-8000-000000000021';
let db: PGlite;

async function service() {
  await db.exec("reset role; set request.jwt.claim.role = 'service_role';");
}

async function user(id: string) {
  await db.exec(`reset role; set request.jwt.claim.sub = '${id}'; set request.jwt.claim.role = 'authenticated'; set role authenticated;`);
}

function account(ownerId = A) {
  return { id: ACCOUNT, ownerId, name: 'Bank', kind: 'bank', address: null, valuationMode: 'detailed', source: 'manual', totalValueUsd: null, totalObservedAt: null, observationId: null, detailComplete: true, stale: false, archived: false, version: 1 };
}

function position(ownerId = A) {
  return { id: POSITION, ownerId, accountId: ACCOUNT, instrumentId: null, name: 'USD cash', assetType: 'cash', kind: 'standard', direction: 'asset', quantity: '100.01', valuationMode: 'fx', currency: 'USD', manualUnitPrice: null, manualTotalValue: null, chainId: null, protocol: null, pool: null, observedAt: '2026-10-09T00:00:00Z', priceObservedAt: null, observationId: null, source: 'manual', stale: false, note: '', unlockAt: null, withdrawalRestriction: '', closed: false, version: 1 };
}

function snapshot(ownerId = A, id = '00000000-0000-4000-8000-000000000031') {
  return { id, ownerId, timestamp: '2026-10-09T00:00:00Z', reason: 'manual', idempotencyKey: id, calculationVersion: '1', carryOnly: false, detailed: true, valueUsd: '100.01', quality: 'complete', valuedCount: 1, totalCount: 1, assetsUsd: '100.01', liabilitiesUsd: '0', compositionKey: 'test', latestObservedAt: '2026-10-09T00:00:00Z', items: [] };
}

async function commit(ownerId: string, version: number, key: string, state: unknown, point: unknown = snapshot(ownerId)) {
  return db.query<{ result: { version: number; replayed: boolean } }>('select public.commit_portfolio($1,$2,$3,$4::jsonb,$5::jsonb,$6) result', [ownerId, version, key, JSON.stringify(state), JSON.stringify(point), 'manual']);
}

describe('PostgreSQL ownership and atomic portfolio operations', () => {
  beforeAll(async () => {
    db = await openTestDatabase([A, B, INACTIVE]);
    await service();
    await db.query('select bootstrap_operator($1)', [A]);
    await db.query('select issue_invitation($1,$2)', [A, 'a'.repeat(64)]);
    await db.query('select redeem_invitation($1,$2)', [B, 'a'.repeat(64)]);
  }, 30_000);

  afterAll(async () => { await db?.close(); });

  it('activates a one-use invitation and prevents replay', async () => {
    await expect(db.query('select redeem_invitation($1,$2)', [INACTIVE, 'a'.repeat(64)])).rejects.toThrow(/INVITATION_INVALID/);
    const result = await db.query<{ get_profile: { activated: boolean } }>('select get_profile($1)', [INACTIVE]);
    expect(result.rows[0].get_profile.activated).toBe(false);
  });

  it('commits exact decimal data and snapshot atomically, with idempotent retry', async () => {
    const state = { accounts: [account()], positions: [position()] };
    const result = await commit(A, 0, 'first', state);
    expect(result.rows[0].result.version).toBe(1);
    const repeat = await commit(A, 0, 'first', state);
    expect(repeat.rows[0].result.replayed).toBe(true);
    const amount = await db.query<{ quantity: string }>('select quantity::text from positions');
    expect(amount.rows[0].quantity).toBe('100.01');
    const points = await db.query<{ count: number }>('select count(*)::int from snapshots');
    expect(points.rows[0].count).toBe(1);
  });

  it('rejects stale writes and leaves existing data intact', async () => {
    await expect(commit(A, 0, 'stale', { accounts: [account()], positions: [position()] })).rejects.toThrow(/VERSION_CONFLICT/);
    const state = await db.query<{ get_portfolio: { version: number } }>('select get_portfolio($1,null,null)', [A]);
    expect(state.rows[0].get_portfolio.version).toBe(1);
  });

  it('rolls back rows when any part of the transaction fails', async () => {
    await expect(commit(B, 0, 'cross-owner', { accounts: [account(B)], positions: [position(B)] }, snapshot(B, '00000000-0000-4000-8000-000000000032'))).rejects.toThrow();
    const rows = await db.query<{ count: number }>('select count(*)::int from accounts where owner_id=$1', [B]);
    expect(rows.rows[0].count).toBe(0);
  });

  it('isolates raw table reads and rejects all direct client writes', async () => {
    await user(B);
    expect((await db.query('select * from accounts')).rows).toHaveLength(0);
    expect((await db.query('select * from snapshots')).rows).toHaveLength(0);
    await expect(db.query('select get_portfolio($1)', [A])).rejects.toThrow(/FORBIDDEN/);
    await expect(db.query('update profiles set is_operator=true')).rejects.toThrow(/permission denied/);
    await expect(db.query('update accounts set data=data')).rejects.toThrow(/permission denied/);
    await expect(commit(B, 0, 'client', { accounts: [], positions: [] }, null)).rejects.toThrow(/permission denied/);
    await user(INACTIVE);
    expect((await db.query('select * from accounts')).rows).toHaveLength(0);
    expect((await db.query('select * from instruments')).rows).toHaveLength(0);
    await expect(db.query('select get_portfolio($1)', [INACTIVE])).rejects.toThrow(/PROFILE_INACTIVE/);
    await service();
  });

  it('does not allow JSON restore to overwrite an existing portfolio', async () => {
    await expect(db.query('select restore_portfolio($1,$2,$3,$4)', [A, 1, 'restore', JSON.stringify({ accounts: [], positions: [], snapshots: [] })])).rejects.toThrow(/PORTFOLIO_NOT_EMPTY/);
  });

  it('deduplicates refresh leases and rejects a wrong completion token', async () => {
    const claimed = await db.query<{ acquire_refresh: { runId: string; leaseToken: string; status: string } }>('select acquire_refresh($1,$2)', [A, 'manual']);
    const first = claimed.rows[0].acquire_refresh;
    expect(first.status).toBe('acquired');
    const repeat = await db.query<{ acquire_refresh: { runId: string; status: string } }>('select acquire_refresh($1,$2)', [A, 'manual']);
    expect(repeat.rows[0].acquire_refresh).toMatchObject({ status: 'running', runId: first.runId });
    await expect(db.query('select finish_refresh($1,$2,$3)', [first.runId, INACTIVE, 'success'])).rejects.toThrow(/LEASE_LOST/);
    await db.query('select finish_refresh($1,$2,$3)', [first.runId, first.leaseToken, 'success']);
  });

  it('keeps history immutable after rename and rejects a malformed snapshot atomically', async () => {
    const named = { ...account(), name: 'Renamed bank', version: 2 };
    const point = snapshot(A, '00000000-0000-4000-8000-000000000033');
    point.items = [{ key: POSITION, accountId: ACCOUNT, name: 'USD cash', valueUsd: '100.01', quantity: '100.01', unitPrice: null, fxRate: '1' }] as never[];
    await commit(A, 1, 'rename', { accounts: [named], positions: [position()] }, point);
    const historical = await db.query<{ data: { items: never[]; valueUsd: string } }>('select data from snapshots where id=$1', [snapshot().id]);
    expect(historical.rows[0].data.valueUsd).toBe('100.01');
    const broken = { ...snapshot(A, '00000000-0000-4000-8000-000000000034'), valueUsd: 100.01 };
    await expect(commit(A, 2, 'bad-decimal', { accounts: [{ ...named, name: 'Must roll back', version: 3 }], positions: [position()] }, broken)).rejects.toThrow(/check constraint/);
    const saved = await db.query<{ data: { name: string } }>('select data from accounts where id=$1', [ACCOUNT]);
    expect(saved.rows[0].data.name).toBe('Renamed bank');
    expect((await db.query('select * from portfolio_operations where idempotency_key=$1', ['bad-decimal'])).rows).toHaveLength(0);
  });

  it('keeps each owner’s wallet cooldown after an open refresh and clears it after a new observation', async () => {
    await service();
    await db.exec('begin');
    try {
      const walletId = '00000000-0000-4000-8000-000000000071';
      const otherWalletId = '00000000-0000-4000-8000-000000000072';
      const retryAfter = '2026-10-10T00:46:00Z';
      for (const [id, ownerId] of [[walletId, A], [otherWalletId, B]]) {
        const wallet = { ...account(ownerId), id, kind: 'evm', source: 'debank', address: `0x${ownerId === A ? '1'.repeat(40) : '2'.repeat(40)}`, valuationMode: 'account_total' };
        await db.query('insert into accounts(id,owner_id,version,data) values($1,$2,1,$3)', [id, ownerId, JSON.stringify(wallet)]);
        await db.query("insert into refresh_runs(owner_id,trigger,status,started_at,errors) values($1,'manual','deferred',now()-interval '2 minutes',$2)", [ownerId, JSON.stringify([{ source: 'debank', accountId: id, code: 'frequency', retryAfter }])]);
      }
      await db.query("insert into refresh_runs(owner_id,trigger,status) values($1,'open','success')", [A]);
      const readStatus = async (ownerId: string) => (await db.query<{ result: { status: string; errors: unknown[]; accountErrors: unknown[] } }>('select get_refresh_status($1) result', [ownerId])).rows[0].result;
      expect(await readStatus(A)).toMatchObject({ status: 'success', errors: [], accountErrors: [{ source: 'debank', accountId: walletId, code: 'frequency', retryAfter }] });
      expect((await readStatus(B)).accountErrors).toEqual([{ source: 'debank', accountId: otherWalletId, code: 'frequency', retryAfter }]);
      const observationId = '00000000-0000-4000-8000-000000000073';
      await db.query('insert into observations(id,owner_id,account_id,observed_at,data) values($1,$2,$3,now(),$4)', [observationId, A, walletId, JSON.stringify({ id: observationId, ownerId: A, source: 'debank', totalValueUsd: '100' })]);
      expect((await readStatus(A)).accountErrors).toEqual([]);
      expect((await readStatus(B)).accountErrors).toHaveLength(1);
    } finally { await db.exec('rollback'); }
  });

  it('rejects fiat manual valuations and cross-owner account references', async () => {
    const state = (await db.query<{ get_portfolio: { accounts: unknown[]; positions: unknown[] } }>('select get_portfolio($1,null,null)', [A])).rows[0].get_portfolio;
    await expect(commit(A, 2, 'fiat-price', { ...state, positions: [{ ...position(), version: 2, valuationMode: 'manual_price', manualUnitPrice: '2' }] }, snapshot(A, '00000000-0000-4000-8000-000000000035'))).rejects.toThrow(/check constraint/);
    await expect(commit(B, 0, 'foreign-account', { accounts: [], positions: [{ ...position(B), id: '00000000-0000-4000-8000-000000000025' }] }, snapshot(B, '00000000-0000-4000-8000-000000000036'))).rejects.toThrow(/foreign key/);
  });

  it('restores an empty portfolio atomically without publishing imported quotes', async () => {
    const restoredAccount = { ...account(B), id: '00000000-0000-4000-8000-000000000012' };
    const restoredPosition = { ...position(B), id: '00000000-0000-4000-8000-000000000022', accountId: restoredAccount.id };
    const point = snapshot(B, '00000000-0000-4000-8000-000000000037');
    const imported = { accounts: [restoredAccount], positions: [restoredPosition], snapshots: [point], observations: [], instruments: [], quotes: [{ id: 'fake-fx', kind: 'fx', price: '999', currency: 'USD' }] };
    await db.query('select restore_portfolio($1,$2,$3,$4)', [B, 0, 'valid-import', JSON.stringify(imported)]);
    const replay = await db.query<{ restore_portfolio: { replayed: boolean } }>('select restore_portfolio($1,$2,$3,$4)', [B, 0, 'valid-import', JSON.stringify(imported)]);
    expect(replay.rows[0].restore_portfolio.replayed).toBe(true);
    expect((await db.query('select * from quotes where id=$1', ['fake-fx'])).rows).toHaveLength(0);
    const operation = await db.query<{ get_operation_result: { action: string } }>('select get_operation_result($1,$2)', [B, 'valid-import']);
    expect(operation.rows[0].get_operation_result.action).toBe('import_json');
  });

  it('allows repeated manual wallet syncs while keeping automatic cooldowns and source backoff', async () => {
    await service();
    await db.exec('begin');
    try {
      const id = '00000000-0000-4000-8000-000000000074';
      const wallet = { ...account(), id, kind: 'evm', source: 'debank', valuationMode: 'account_total', address: `0x${'7'.repeat(40)}` };
      await db.query('insert into accounts(id,owner_id,version,data) values($1,$2,1,$3)', [id, A, JSON.stringify(wallet)]);
      for (let index = 0; index < 2; index++) {
        const run = (await db.query<{ result: { status: string; runId: string; leaseToken: string } }>("select acquire_refresh($1,'manual') result", [A])).rows[0].result;
        expect(run.status).toBe('acquired');
        const attempt = (await db.query<{ result: { status: string; attemptId: string } }>('select reserve_browser_attempt($1,$2,$3) result', [run.runId, run.leaseToken, id])).rows[0].result;
        expect(attempt.status).toBe('acquired');
        await db.query('select finish_browser_attempt($1,$2,$3,1)', [attempt.attemptId, run.runId, run.leaseToken]);
        await db.query("select finish_refresh($1,$2,'success')", [run.runId, run.leaseToken]);
        await db.exec("update browser_executor set next_allowed_at=now()-interval '1 second' where singleton");
      }
      await db.exec("update refresh_runs set started_at=now()-interval '2 minutes'");
      const automatic = (await db.query<{ result: { runId: string; leaseToken: string } }>("select acquire_refresh($1,'cron') result", [A])).rows[0].result;
      expect((await db.query<{ result: { reason: string } }>('select reserve_browser_attempt($1,$2,$3) result', [automatic.runId, automatic.leaseToken, id])).rows[0].result.reason).toBe('frequency');
      await db.query("select finish_refresh($1,$2,'deferred')", [automatic.runId, automatic.leaseToken]);
      await db.exec("update browser_attempts set next_available_at=now()+interval '5 minutes'");
      const manual = (await db.query<{ result: { runId: string; leaseToken: string } }>("select acquire_refresh($1,'manual') result", [A])).rows[0].result;
      expect((await db.query<{ result: { status: string } }>('select reserve_browser_attempt($1,$2,$3) result', [manual.runId, manual.leaseToken, id])).rows[0].result.status).toBe('deferred');
    } finally { await db.exec('rollback'); }
  });

  it('shares the daily browser budget between manual and automatic syncs', async () => {
    async function reserve(index: number, trigger: 'manual' | 'cron') {
      const id = `00000000-0000-4000-8000-${String(100 + index).padStart(12, '0')}`;
      const wallet = { ...account(), id, kind: 'evm', source: 'debank', address: `0x${String(index).padStart(40, '0')}` };
      await db.query('insert into accounts(id,owner_id,version,data) values($1,$2,1,$3)', [id, A, JSON.stringify(wallet)]);
      await db.exec("update refresh_runs set started_at=now()-interval '2 minutes'; update browser_executor set lease_until=null,next_allowed_at=null;");
      const run = (await db.query<{ acquire_refresh: { runId: string; leaseToken: string } }>('select acquire_refresh($1,$2)', [A, trigger])).rows[0].acquire_refresh;
      const result = (await db.query<{ reserve_browser_attempt: { status: string; attemptId: string; reason: string } }>('select reserve_browser_attempt($1,$2,$3)', [run.runId, run.leaseToken, id])).rows[0].reserve_browser_attempt;
      if (result.status === 'acquired') {
        await db.query('select finish_browser_attempt($1,$2,$3)', [result.attemptId, run.runId, run.leaseToken]);
      }
      await db.query('select finish_refresh($1,$2,$3)', [run.runId, run.leaseToken, result.status === 'acquired' ? 'success' : 'deferred']);
      return result;
    }
    expect((await reserve(1, 'manual')).status).toBe('acquired');
    expect((await reserve(2, 'manual')).status).toBe('acquired');
    expect((await reserve(3, 'manual')).status).toBe('acquired');
    for (let i = 4; i <= 9; i++) expect((await reserve(i, 'cron')).status).toBe('acquired');
    expect(await reserve(10, 'cron')).toMatchObject({ status: 'deferred', reason: 'daily_budget' });
    const budget = await db.query<{ charged: string; manual: string }>('select charged_seconds::text charged, manual_seconds::text manual from browser_budget');
    expect(budget.rows[0]).toEqual({ charged: '405', manual: '135' });
    await db.exec("update refresh_runs set started_at=now()-interval '2 minutes'; update browser_executor set lease_until=null,next_allowed_at=null; update browser_attempts set started_at=now()-interval '2 days';");
    const run = (await db.query<{ acquire_refresh: { runId: string; leaseToken: string } }>('select acquire_refresh($1,$2)', [A, 'cron'])).rows[0].acquire_refresh;
    const result = (await db.query<{ reserve_browser_attempt: { status: string; reason: string } }>('select reserve_browser_attempt($1,$2,$3)', [run.runId, run.leaseToken, '00000000-0000-4000-8000-000000000104'])).rows[0].reserve_browser_attempt;
    expect(result).toMatchObject({ status: 'deferred', reason: 'daily_budget' });
    await db.query('select finish_refresh($1,$2,$3)', [run.runId, run.leaseToken, 'deferred']);
  });

  it('reserves an account address even after archiving and enforces ten addresses', async () => {
    const state = (await db.query<{ get_portfolio: { accounts: Record<string, unknown>[]; positions: unknown[] } }>('select get_portfolio($1,null,null)', [A])).rows[0].get_portfolio;
    const duplicate = { ...account(), id: '00000000-0000-4000-8000-000000000199', kind: 'evm', source: 'debank', address: `0x${'1'.padStart(40, '0')}` };
    await expect(commit(A, 2, 'eleventh-wallet', { ...state, accounts: [...state.accounts, duplicate] }, snapshot(A, '00000000-0000-4000-8000-000000000038'))).rejects.toThrow(/ADDRESS_LIMIT_REACHED/);
    await db.exec(`update accounts set data=jsonb_set(data,'{archived}','true') where id='00000000-0000-4000-8000-000000000101'`);
    await expect(db.query('insert into accounts(id,owner_id,version,data) values($1,$2,1,$3)', [duplicate.id, A, JSON.stringify(duplicate)])).rejects.toThrow(/unique constraint/);
    const otherWallet = { ...duplicate, ownerId: B };
    await db.query('insert into accounts(id,owner_id,version,data) values($1,$2,1,$3)', [otherWallet.id, B, JSON.stringify(otherWallet)]);
  });

  it('throttles shared quote calls globally and keeps newer source data', async () => {
    expect((await db.query<{ claim_quote_refresh: boolean }>("select claim_quote_refresh('fx')")).rows[0].claim_quote_refresh).toBe(true);
    expect((await db.query<{ claim_quote_refresh: boolean }>("select claim_quote_refresh('fx')")).rows[0].claim_quote_refresh).toBe(false);
    // The slot opens again at the top of the next clock hour, not an hour after the claim.
    expect((await db.query<{ aligned: boolean }>("select next_allowed_at = date_trunc('hour', now() at time zone 'UTC') at time zone 'UTC' + interval '1 hour' aligned from source_refresh_slots where source='fx'")).rows[0].aligned).toBe(true);
    await db.exec("update source_refresh_slots set next_allowed_at=now()+interval '1 second' where source='fx'");
    expect((await db.query<{ claim_quote_refresh: boolean }>("select claim_quote_refresh('fx')")).rows[0].claim_quote_refresh).toBe(false);
    await db.exec("update source_refresh_slots set next_allowed_at=now()-interval '1 second' where source='fx'");
    expect((await db.query<{ claim_quote_refresh: boolean }>("select claim_quote_refresh('fx')")).rows[0].claim_quote_refresh).toBe(true);
    const quote = { id: 'fx:EUR', instrumentId: null, currency: 'EUR', price: '1.1234567890123456789', kind: 'fx', source: 'test', observedAt: '2026-10-09T00:00:00Z', fetchedAt: '2026-10-09T00:00:00Z', dataDate: '2026-10-09', stale: false };
    await db.query('select store_quotes($1)', [JSON.stringify([quote])]);
    await db.query('select store_quotes($1)', [JSON.stringify([{ ...quote, price: '99', observedAt: '2026-10-08T00:00:00Z' }])]);
    expect((await db.query<{ price: string }>("select price::text from quotes where id='fx:EUR'")).rows[0].price).toBe(quote.price);
    await user(B);
    await expect(db.query("update quotes set data=data")).rejects.toThrow(/permission denied/);
    await service();
  });

  it('removes inactive access immediately and applies activation cap atomically', async () => {
    await db.query('update profiles set activated=false where id=$1', [B]);
    await user(B);
    expect((await db.query('select * from accounts')).rows).toHaveLength(0);
    await expect(db.query('select get_portfolio($1)', [B])).rejects.toThrow(/PROFILE_INACTIVE/);
    await service();
    await db.query('update profiles set activated=true where id=$1', [B]);
    for (let i = 4; i <= 12; i++) {
      const id = `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`;
      await db.query('insert into auth.users values($1)', [id]);
      const hash = String(i).padStart(64, 'b');
      await db.query('select issue_invitation($1,$2)', [A, hash]);
      if (i < 12) await db.query('select redeem_invitation($1,$2)', [id, hash]);
      else await expect(db.query('select redeem_invitation($1,$2)', [id, hash])).rejects.toThrow(/USER_LIMIT_REACHED/);
    }
    expect((await db.query<{ count: number }>('select count(*)::int from profiles where activated')).rows[0].count).toBe(10);
  });

  it('reads chart summaries by range and fetches historical details only on request', async () => {
    type State = { accounts: unknown[]; snapshots: { id: string; items: unknown[] }[] };
    const summary = (await db.query<{ state: State }>('select get_portfolio($1,null,null) state', [A])).rows[0].state;
    expect(summary.snapshots.every(s => s.items.length === 0)).toBe(true);
    const detailed = (await db.query<{ state: State }>('select get_portfolio($1,null,null,true) state', [A])).rows[0].state;
    expect(detailed.snapshots.find(s => s.id === '00000000-0000-4000-8000-000000000033')?.items).toHaveLength(1);
    const outside = (await db.query<{ state: State }>('select get_portfolio($1,$2,$3) state', [A, '2030-01-01T00:00:00Z', '2030-01-02T00:00:00Z'])).rows[0].state;
    expect(outside.snapshots).toHaveLength(0);
    expect(outside.accounts.length).toBeGreaterThan(0);
    const compact = { ...snapshot(A, '00000000-0000-4000-8000-000000000040'), detailed: false, items: [{ key: 'discard', accountId: ACCOUNT, valueUsd: '100.01' }] };
    await db.query('select insert_snapshot($1,$2,$3)', [A, JSON.stringify(compact), 'compact']);
    expect((await db.query('select * from snapshot_items where snapshot_id=$1', [compact.id])).rows).toHaveLength(0);
  });

  it('caps manual positions and keeps operator metrics inaccessible to friends', async () => {
    const state = (await db.query<{ state: { accounts: unknown[] } }>('select get_portfolio($1,null,null) state', [A])).rows[0].state;
    const positions = Array.from({ length: 201 }, (_, index) => ({ ...position(), id: index === 0 ? POSITION : crypto.randomUUID() }));
    await expect(commit(A, 2, 'position-cap', { ...state, positions }, snapshot(A, '00000000-0000-4000-8000-000000000041'))).rejects.toThrow(/POSITION_LIMIT_REACHED/);
    await expect(db.query('select get_operator_status($1)', [B])).rejects.toThrow(/FORBIDDEN/);
    const operator = (await db.query<{ status: { activeUsers: number; databaseBytes: number; browser: { chargedSeconds: number } } }>('select get_operator_status($1) status', [A])).rows[0].status;
    expect(operator.activeUsers).toBe(10);
    expect(operator.databaseBytes).toBeGreaterThan(0);
    expect(operator.browser.chargedSeconds).toBe(405);
  });

  it('pauses new activation and optional snapshots before exhausting storage', async () => {
    await db.exec('update app_limits set database_limit_bytes=1');
    const status = (await db.query<{ status: { registrationsPaused: boolean } }>('select get_operator_status($1) status', [A])).rows[0].status;
    expect(status.registrationsPaused).toBe(true);
    await expect(db.query('select redeem_invitation($1,$2)', ['00000000-0000-4000-8000-000000000012', '12'.padStart(64, 'b')])).rejects.toThrow(/REGISTRATIONS_PAUSED/);
    const state = (await db.query<{ state: unknown }>('select get_portfolio($1,null,null) state', [A])).rows[0].state;
    const point = { ...snapshot(A, '00000000-0000-4000-8000-000000000042'), reason: 'refresh' };
    await commit(A, 2, 'storage-pressure', state, point);
    expect((await db.query('select * from snapshots where id=$1', [point.id])).rows).toHaveLength(0);
    expect((await db.query('select * from accounts where owner_id=$1', [A])).rows.length).toBeGreaterThan(0);
    await db.exec('update app_limits set database_limit_bytes=500000000');
  });

  it('stores a negative DeFi net value while debt magnitudes remain nonnegative', async () => {
    const defi = { ...position(), id: '00000000-0000-4000-8000-000000000029', assetType: 'crypto', kind: 'defi', valuationMode: 'manual_total', quantity: null, manualTotalValue: '-30.000000000000000001' };
    await db.query('insert into positions(id,owner_id,account_id,version,data) values($1,$2,$3,1,$4)', [defi.id, A, ACCOUNT, JSON.stringify(defi)]);
    expect((await db.query<{ value: string }>('select manual_total_value::text value from positions where id=$1', [defi.id])).rows[0].value).toBe(defi.manualTotalValue);
    await expect(db.query('update positions set data=$1 where id=$2', [JSON.stringify({ ...defi, direction: 'liability' }), defi.id])).rejects.toThrow(/check constraint/);
  });

  it('derives observation bounds correctly from out-of-order restored history', async () => {
    const later = { ...snapshot(B, '00000000-0000-4000-8000-000000000043'), timestamp: '2026-10-10T00:10:00Z', reason: 'daily' };
    const earlier = { ...later, id: '00000000-0000-4000-8000-000000000044', timestamp: '2026-10-01T00:10:00Z' };
    await db.query('select insert_snapshot($1,$2,$3)', [B, JSON.stringify(later), 'later-daily']);
    await db.query('select insert_snapshot($1,$2,$3)', [B, JSON.stringify(earlier), 'earlier-daily']);
    const bounds = (await db.query<{ start: string; end: string }>("select settings->>'observationStartedAt' start,to_char(last_daily_at at time zone 'UTC','YYYY-MM-DD') end from profiles where id=$1", [B])).rows[0];
    expect(bounds.start).toBe(earlier.timestamp);
    expect(bounds.end).toBe('2026-10-10');
  });

  it('offers the shared approved catalog to empty portfolios without exposing another user metadata', async () => {
    const instrument = { id: 'native:1', assetType: 'crypto', name: 'Ether', symbol: 'ETH', currency: 'USD', quoteUnitFactor: '1', provider: null, providerId: null, exchange: null, isin: null, chainId: '1', contractAddress: null, native: true, iconUrl: null };
    await db.query('select store_quotes($1,$2)', ['[]', JSON.stringify([instrument])]);
    await db.query('update profiles set restored_instruments=$1 where id=$2', [JSON.stringify([{ ...instrument, id: 'private-asset', name: 'Private asset' }]), A]);
    const emptyOwner = '00000000-0000-4000-8000-000000000004';
    await user(emptyOwner);
    const result = (await db.query<{ state: { positions: unknown[]; instruments: { id: string }[] } }>('select get_portfolio($1) state', [emptyOwner])).rows[0].state;
    expect(result.positions).toHaveLength(0);
    expect(result.instruments).toContainEqual(instrument);
    expect(result.instruments.some(row => row.id === 'private-asset')).toBe(false);
    await user(A);
    const own = (await db.query<{ state: { instruments: { id: string }[] } }>('select get_portfolio($1) state', [A])).rows[0].state;
    expect(own.instruments.some(row => row.id === 'private-asset')).toBe(true);
    await service();
  });

  it('persists an unlisted private investment without changing the existing portfolio', async () => {
    const before = (await db.query<{ state: { version: number; accounts: unknown[]; positions: Record<string, unknown>[] } }>('select get_portfolio($1,null,null) state', [A])).rows[0].state;
    const privatePosition = { ...position(), id: '00000000-0000-4000-8000-000000000088', name: 'Unlisted investment', assetType: 'private', quantity: null, valuationMode: 'manual_total', manualTotalValue: '35000', locked: true };
    await commit(A, before.version, 'private-investment', { ...before, positions: [...before.positions, privatePosition] }, snapshot(A, '00000000-0000-4000-8000-000000000089'));
    const after = (await db.query<{ state: { accounts: unknown[]; positions: Record<string, unknown>[] } }>('select get_portfolio($1,null,null) state', [A])).rows[0].state;
    expect(after.accounts).toEqual(before.accounts);
    expect(after.positions.filter(row => row.id !== privatePosition.id)).toEqual(before.positions);
    expect(after.positions.find(row => row.id === privatePosition.id)).toEqual(privatePosition);
  });

  it('accepts private instruments while rejecting private user metadata in the shared catalog', async () => {
    const instrument = { id: 'unlisted:venture', assetType: 'private', name: 'Venture', quoteUnitFactor: '1' };
    for (const metadata of [{ ownerId: A }, { note: 'Private investor note' }]) {
      await expect(db.query('select store_quotes($1,$2)', ['[]', JSON.stringify([{ ...instrument, assetType: 'equity', ...metadata }])])).rejects.toThrow(/check constraint/);
    }
    await db.query('select store_quotes($1,$2)', ['[]', JSON.stringify([instrument])]);
    expect((await db.query<{ data: unknown }>('select data from instruments where id=$1', [instrument.id])).rows[0].data).toEqual(instrument);
  });
});
