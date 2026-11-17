import type { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openTestDatabase } from './harness.ts';

const A = '00000000-0000-4000-8000-000000000001';
const B = '00000000-0000-4000-8000-000000000002';
const BANK = '00000000-0000-4000-8000-000000000011';
const WALLET = '00000000-0000-4000-8000-000000000012';
const CASH = '00000000-0000-4000-8000-000000000021';
const TOKEN = '00000000-0000-4000-8000-000000000022';
const ADDRESS = `0x${'a'.repeat(40)}`;
let db: PGlite;
let point = 100;

type Row = Record<string, unknown>;
const account = (id: string, extra: Row = {}): Row => ({ id, ownerId: A, name: 'Bank', kind: 'bank', address: null, valuationMode: 'detailed', source: 'manual', totalValueUsd: null, totalObservedAt: null, observationId: null, detailComplete: true, stale: false, archived: false, version: 1, ...extra });
const wallet = (id: string, address: string, extra: Row = {}) => account(id, { name: 'Wallet', kind: 'evm', address, ...extra });
const position = (id: string, accountId: string): Row => ({ id, ownerId: A, accountId, instrumentId: null, name: 'USD cash', assetType: 'cash', kind: 'standard', direction: 'asset', quantity: '5', valuationMode: 'fx', currency: 'USD', manualUnitPrice: null, manualTotalValue: null, chainId: null, protocol: null, pool: null, observedAt: '2026-11-01T00:00:00Z', priceObservedAt: null, observationId: null, source: 'manual', stale: false, note: '', unlockAt: null, withdrawalRestriction: '', closed: false, version: 1 });
const observation = (id: string, accountId: string, positionId: string | null): Row => ({ id, ownerId: A, accountId, positionId, source: 'manual', observedAt: '2026-11-01T00:00:00Z', fetchedAt: '2026-11-01T00:00:00Z', sourceAge: null, parserVersion: 'manual-v1', totalValueUsd: '5', detailComplete: false });
const snapshot = (items: Row[] = [], ownerId = A): Row => {
  const id = `00000000-0000-4000-8000-${String(++point).padStart(12, '0')}`;
  return { id, ownerId, timestamp: '2026-11-01T00:00:00Z', reason: 'manual', idempotencyKey: id, calculationVersion: '1', carryOnly: false, detailed: items.length > 0, valueUsd: '10', quality: 'complete', valuedCount: items.length, totalCount: items.length, assetsUsd: '10', liabilitiesUsd: '0', compositionKey: 'test', latestObservedAt: '2026-11-01T00:00:00Z', items };
};
const item = (accountId: string, positionId: string | null) => ({ key: `item-${accountId}-${positionId}`, accountId, positionId, valueUsd: '5', includedInTotal: true });

const version = async () => (await db.query<{ version: number }>('select version::int from profiles where id=$1', [A])).rows[0].version;
const stored = async () => (await db.query<{ value: { accounts: Row[]; positions: Row[]; observations: Row[] } }>('select get_portfolio($1,null,null) value', [A])).rows[0].value;
const commit = async (key: string, state: Row, observations: Row[] = [], current?: number) =>
  db.query('select commit_portfolio($1,$2,$3,$4::jsonb,$5::jsonb,$6,$7::jsonb)', [A, current ?? await version(), key, JSON.stringify(state), JSON.stringify(snapshot()), 'manual', JSON.stringify(observations)]);
const remove = async (key: string, accountId: string, state: Row, current?: number) =>
  (await db.query<{ value: { version: number; replayed: boolean } }>('select delete_account($1,$2,$3,$4,$5::jsonb,$6::jsonb) value', [A, current ?? await version(), key, accountId, JSON.stringify(state), JSON.stringify(snapshot())])).rows[0].value;

describe('account deletion and the active wallet limit', () => {
  beforeAll(async () => {
    db = await openTestDatabase([A, B]);
    await db.query('insert into profiles(id,activated) values($1,true),($2,true)', [A, B]);
    await commit('setup', { accounts: [account(BANK), wallet(WALLET, ADDRESS, { archived: true })], positions: [position(CASH, BANK), position(TOKEN, WALLET)] },
      [observation('00000000-0000-4000-8000-000000000031', WALLET, null), observation('00000000-0000-4000-8000-000000000032', WALLET, TOKEN), observation('00000000-0000-4000-8000-000000000033', BANK, CASH)]);
    // A detailed snapshot that holds the wallet: history must keep it after the wallet is deleted.
    await db.query('select insert_snapshot($1,$2::jsonb,$3)', [A, JSON.stringify(snapshot([item(BANK, CASH), item(WALLET, TOKEN)])), 'history']);
  }, 30_000);
  afterAll(async () => { await db?.close(); });

  it('refuses a stale version, an unknown account and a state that still holds the account', async () => {
    const rest = { accounts: [account(BANK)], positions: [position(CASH, BANK)] };
    await expect(remove('stale', WALLET, rest, 0)).rejects.toThrow(/VERSION_CONFLICT/);
    await expect(remove('unknown', '00000000-0000-4000-8000-000000000099', rest)).rejects.toThrow(/NOT_FOUND/);
    await expect(remove('kept', WALLET, { ...rest, positions: [...rest.positions, position(TOKEN, WALLET)] })).rejects.toThrow(/INVALID_STATE/);
    expect((await stored()).accounts).toHaveLength(2);
  });

  it('refuses while a DeBank sync of the wallet is running, then allows deletion after the lease expires', async () => {
    await db.exec('begin');
    try {
      const run = (await db.query<{ id: string }>("insert into refresh_runs(owner_id,trigger) values($1,'manual') returning id", [A])).rows[0].id;
      await db.exec("insert into browser_budget(day) values(current_date) on conflict do nothing");
      await db.query("insert into browser_attempts(owner_id,run_id,account_id,account_version,day,manual) values($1,$2,$3,1,current_date,true)", [A, run, WALLET]);
      const rest = { accounts: [account(BANK)], positions: [position(CASH, BANK)] };
      await db.exec('savepoint before_delete');
      await expect(remove('syncing', WALLET, rest)).rejects.toThrow(/ACCOUNT_SYNCING/);
      await db.exec('rollback to savepoint before_delete');
      await db.query("update refresh_runs set lease_until=now()-interval '1 second' where id=$1", [run]);
      await expect(remove('expired', WALLET, rest)).resolves.toMatchObject({ replayed: false });
    } finally { await db.exec('rollback'); }
  });

  it('deletes the account, its positions, observations and sync attempts, and keeps history', async () => {
    await db.exec('begin');
    const run = (await db.query<{ id: string }>("insert into refresh_runs(owner_id,trigger,status) values($1,'manual','success') returning id", [A])).rows[0].id;
    await db.exec("insert into browser_budget(day) values(current_date) on conflict do nothing");
    await db.query("insert into browser_attempts(owner_id,run_id,account_id,account_version,day,manual,outcome) values($1,$2,$3,1,current_date,true,'success')", [A, run, WALLET]);
    await db.exec('commit');
    const before = await version();
    const result = await remove('delete-wallet', WALLET, { accounts: [account(BANK)], positions: [position(CASH, BANK)] });
    expect(result).toMatchObject({ version: before + 1, replayed: false });
    const state = await stored();
    expect(state.accounts.map(row => row.id)).toEqual([BANK]);
    expect(state.positions.map(row => row.id)).toEqual([CASH]);
    expect(state.observations.map(row => row.accountId)).toEqual([BANK]);
    expect((await db.query<{ count: number }>('select count(*)::int from browser_attempts where account_id=$1', [WALLET])).rows[0].count).toBe(0);
    const history = await db.query<{ account: string }>("select data->>'accountId' account from snapshot_items where owner_id=$1 order by 1", [A]);
    expect(history.rows.map(row => row.account)).toEqual([BANK, WALLET]);
    expect((await db.query<{ action: string }>('select action from portfolio_operations where idempotency_key=$1', ['delete-wallet'])).rows[0].action).toBe('delete_account');
  });

  it('replays a repeated deletion and refuses the key for another action', async () => {
    const current = await version();
    expect(await remove('delete-wallet', WALLET, { accounts: [account(BANK)], positions: [position(CASH, BANK)] }, current - 1)).toMatchObject({ replayed: true });
    expect(await version()).toBe(current);
    await expect(commit('delete-wallet', { accounts: [account(BANK)], positions: [position(CASH, BANK)] })).rejects.toThrow(/IDEMPOTENCY_CONFLICT/);
  });

  it('frees the deleted address for a new wallet', async () => {
    await commit('re-add', { accounts: [account(BANK), wallet('00000000-0000-4000-8000-000000000013', ADDRESS)], positions: [position(CASH, BANK)] });
    expect((await stored()).accounts.map(row => row.address)).toContain(ADDRESS);
  });

  it('only counts wallets with DeBank sync enabled toward the ten slots', async () => {
    const current = (await stored()).accounts.filter(row => row.id !== '00000000-0000-4000-8000-000000000013');
    const wallets = (count: number, start: number, extra: Row = {}) => Array.from({ length: count }, (_, index) => wallet(`00000000-0000-4000-8000-0000000002${String(start + index).padStart(2, '0')}`, `0x${String(start + index).padStart(40, '0')}`, extra));
    const existing = (await stored()).accounts.filter(row => row.id === '00000000-0000-4000-8000-000000000013');
    const archived = wallets(3, 1, { source: 'debank', archived: true });
    const active = wallets(10, 4, { source: 'debank' });
    const [paused] = wallets(1, 14, { source: 'debank', syncPaused: true });
    const positions = [position(CASH, BANK)];
    const otherAccounts = [...current, ...existing, ...archived];
    await commit('ten-enabled', { accounts: [...otherAccounts, ...active, paused], positions });
    const resumed = { ...paused, version: 2, syncPaused: false };
    await expect(commit('eleven-enabled', { accounts: [...otherAccounts, ...active, resumed], positions })).rejects.toThrow(/ADDRESS_LIMIT_REACHED/);

    const run = (await db.query<{ result: { runId: string; leaseToken: string } }>("select acquire_refresh($1,'manual') result", [A])).rows[0].result;
    const reserve = async () => (await db.query<{ result: unknown }>('select reserve_browser_attempt($1,$2,$3) result', [run.runId, run.leaseToken, paused.id])).rows[0].result;
    expect(await reserve()).toEqual({ status: 'deferred', reason: 'sync_paused' });
    expect((await db.query('select id from browser_attempts where account_id=$1', [paused.id])).rows).toEqual([]);
    const [first, ...remaining] = active;
    await commit('swap-slot', { accounts: [...otherAccounts, { ...first, version: 2, syncPaused: true }, ...remaining, resumed], positions });
    expect(await reserve()).toMatchObject({ status: 'acquired' });
  });

  it('restores history naming a deleted account but not one that belongs to another owner', async () => {
    await db.query('select insert_snapshot($1,$2::jsonb,$3)', [A, JSON.stringify(snapshot([item('00000000-0000-4000-8000-000000000098', null)])), 'import:deleted']);
    const foreign = '00000000-0000-4000-8000-000000000097';
    await db.query('insert into accounts(id,owner_id,version,data) values($1,$2,1,$3)', [foreign, B, JSON.stringify({ ...account(foreign), ownerId: B })]);
    await expect(db.query('select insert_snapshot($1,$2::jsonb,$3)', [A, JSON.stringify(snapshot([item(foreign, null)])), 'import:foreign'])).rejects.toThrow(/SNAPSHOT_ACCOUNT_MISMATCH/);
  });

  it('denies direct authenticated and anonymous execution', async () => {
    for (const role of ['authenticated', 'anon']) {
      await db.exec(`set role ${role};`);
      await expect(remove('direct', BANK, { accounts: [], positions: [] }, 0)).rejects.toThrow(/permission denied/);
      await db.exec('reset role;');
    }
  });
});
