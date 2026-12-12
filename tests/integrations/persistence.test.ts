import { createHash } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { PGlite } from '@electric-sql/pglite';
import { openTestDatabase } from '../database/harness.ts';
import { PASSWORD, realDatabase } from './support.ts';
import { createHandler } from '../../src/lib/server/api.ts';
import { positionsToCsv } from '../../src/lib/domain/transfer.ts';
import { createSnapshot } from '../../src/lib/domain/history.ts';
import type { Account, Position } from '../../src/lib/domain/types.ts';

const owner = '11111111-1111-4111-8111-111111111111';
const second = '22222222-2222-4222-8222-222222222222';
const third = '66666666-6666-4666-8666-666666666666';
const preferencesOwner = '77777777-7777-4777-8777-777777777777';
const accountId = '33333333-3333-4333-8333-333333333333';
const positionId = '44444444-4444-4444-8444-444444444444';
let database: PGlite;
let handler: ReturnType<typeof createHandler>;

/** Each scenario below has a portfolio of its own, so the session of a call is taken to belong to that portfolio. */
const sessionToken = (caller: string) => caller.replaceAll('-', '').repeat(2);
const deletedOwner = '55555555-5555-4555-8555-555555555555';
const portfolios = [owner, second, third, preferencesOwner, deletedOwner];

beforeAll(async () => {
  database = await openTestDatabase(portfolios);
  const real = realDatabase(database);
  const sessions = new Map(portfolios.map(id => [createHash('sha256').update(`${sessionToken(id)}:${PASSWORD}`).digest('hex'), id]));
  handler = createHandler({ password: PASSWORD }, <T>(name: string, params?: Record<string, unknown>) =>
    name === 'resolve_session' ? Promise.resolve({ ownerId: sessions.get(params!.p_token_hash as string) } as T) : real<T>(name, params));
}, 20_000);
afterAll(async () => { await database?.close(); });

const call = (input: Record<string, unknown>, caller = owner) => handler(new Request('https://edge.example', { method: 'POST', headers: { cookie: `portfolio_session=${sessionToken(caller)}` }, body: JSON.stringify(input) }));
/** Every saved snapshot, read the way the app's charts read a range: replies to changes carry none. */
const history = async (caller = owner) => (await (await call({ action: 'read', from: '1970-01-01T00:00:00Z' }, caller)).json()).state.snapshots as { valueUsd: string }[];

describe('HTTP to real PostgreSQL persistence', () => {
  it('invalidates a cached view on a quote-only update and keeps chart replies narrow', async () => {
    const read = async (args: Record<string, unknown>) => (await call({ action: 'read', ...args }, preferencesOwner)).json();
    const before = await read({});
    expect((await read({ known: before.tag })).unchanged).toBe(true);
    await database.exec('begin');
    try {
      const now = new Date().toISOString();
      const quote = { id: 'fx:CHF', kind: 'fx', source: 'ECB', instrumentId: null, currency: 'CHF', price: '1.1', observedAt: now, fetchedAt: now, stale: false };
      await database.query('select store_quotes($1)', [JSON.stringify([quote])]);
      const changed = await read({ known: before.tag });
      expect(changed.version).toBe(before.version);
      expect(changed.tag).not.toEqual(before.tag);
      expect(changed.state.quotes).toContainEqual(quote);
      expect(await read({ from: '2020-01-01', snapshotsOnly: true })).toEqual({ state: { snapshots: [] } });
    } finally { await database.exec('rollback'); }
  });

  it('persists clock settings in PostgreSQL without losing them on an older timezone-only save', async () => {
    const save = (input: Record<string, unknown>) => call(input, preferencesOwner);
    const initial = await (await save({ action: 'read' })).json();
    const saved = await save({ action: 'save_settings', settings: { timezone: 'Asia/Kolkata', timeFormat: '12h' }, expectedVersion: initial.version, idempotencyKey: 'clock-preference' });
    expect(saved.status).toBe(200);
    const state = await saved.json();
    expect(state.state.settings).toMatchObject({ timezone: 'Asia/Kolkata', timeFormat: '12h', observationStartedAt: expect.any(String) });
    const oldClient = await save({ action: 'save_settings', settings: { timezone: 'UTC' }, expectedVersion: state.version, idempotencyKey: 'timezone-only-preference' });
    expect(oldClient.status).toBe(200);
    expect((await oldClient.json()).state.settings.timeFormat).toBe('12h');
    const read = await (await save({ action: 'read' })).json();
    expect(read.state.settings.timeFormat).toBe('12h');
    expect(read.state.settings.observationStartedAt).toBe(state.state.settings.observationStartedAt);
    const version = read.version;
    await expect(database.query('select commit_portfolio($1,$2,$3,$4::jsonb,null,$5)', [preferencesOwner, version, 'invalid-clock', JSON.stringify({ ...read.state, settings: { ...read.state.settings, timeFormat: null } }), 'save_settings'])).rejects.toThrow('INVALID_TIME_FORMAT');
    expect((await (await save({ action: 'read' })).json()).version).toBe(version);
  });

  it('persists the number style and keeps it on saves that leave it out', async () => {
    const save = (input: Record<string, unknown>) => call(input, preferencesOwner);
    const initial = await (await save({ action: 'read' })).json();
    const saved = await save({ action: 'save_settings', settings: { timezone: 'UTC', numberFormat: 'dot_comma', currencyFormat: 'symbol_after' }, expectedVersion: initial.version, idempotencyKey: 'number-style' });
    expect(saved.status).toBe(200);
    const state = await saved.json();
    const timezoneOnly = await save({ action: 'save_settings', settings: { timezone: 'Asia/Tokyo' }, expectedVersion: state.version, idempotencyKey: 'number-style-timezone-only' });
    expect(timezoneOnly.status).toBe(200);
    const read = await (await save({ action: 'read' })).json();
    expect(read.state.settings).toMatchObject({ timezone: 'Asia/Tokyo', numberFormat: 'dot_comma', currencyFormat: 'symbol_after' });
    const commit = (settings: Record<string, unknown>, key: string) => database.query('select commit_portfolio($1,$2,$3,$4::jsonb,null,$5)', [preferencesOwner, read.version, key, JSON.stringify({ ...read.state, settings: { ...read.state.settings, ...settings } }), 'save_settings']);
    await expect(commit({ numberFormat: 'bad' }, 'invalid-number-format')).rejects.toThrow('INVALID_NUMBER_FORMAT');
    await expect(commit({ currencyFormat: null }, 'invalid-currency-format')).rejects.toThrow('INVALID_CURRENCY_FORMAT');
  });
  it('saves manual state, observes canonical valuation, and replays without duplicated history', async () => {
    const account: Account = { id: accountId, ownerId: owner, name: 'Bank', kind: 'bank', address: null, valuationMode: 'detailed', source: 'manual', totalValueUsd: null, totalObservedAt: null, observationId: null, detailComplete: true, stale: false, archived: false, version: 0 };
    const created = await call({ action: 'save_account', account, expectedVersion: 0, idempotencyKey: 'create-account' });
    expect(created.status, JSON.stringify(await created.clone().json())).toBe(200);
    const saved = await created.json();
    expect(saved.version).toBe(1);
    // A snapshot of the empty account exists, but none counted a holding: the overview still offers a first asset.
    expect(saved.history).toEqual({ snapshots: true, holdings: false });
    const position: Position = { id: positionId, ownerId: owner, accountId, instrumentId: null, name: 'USD cash', assetType: 'cash', kind: 'standard', direction: 'asset', quantity: '100.25', valuationMode: 'fx', currency: 'USD', manualUnitPrice: null, manualTotalValue: null, chainId: null, protocol: null, pool: null, observedAt: new Date().toISOString(), priceObservedAt: null, observationId: null, source: 'manual', stale: false, note: '', unlockAt: null, withdrawalRestriction: '', closed: false, version: 0 };
    const request = { action: 'save_position', position, expectedVersion: 1, idempotencyKey: 'create-position' };
    const inserted = await call(request);
    expect(inserted.status, JSON.stringify(await inserted.clone().json())).toBe(200);
    const valued = await inserted.json();
    expect(valued.version).toBe(2);
    expect(valued.state.snapshots).toEqual([]);
    expect(valued.history).toEqual({ snapshots: true, holdings: true });
    expect((await history()).at(-1)!.valueUsd).toBe('100.25');
    const replay = await call(request);
    expect(replay.status).toBe(200);
    expect((await replay.json()).version).toBe(2);
    expect(await history()).toHaveLength(2);
    const confirm = { action: 'confirm_account_positions', accountId, expectedVersion: 2, idempotencyKey: 'confirm-account' };
    const confirmation = await call(confirm);
    expect(confirmation.status, JSON.stringify(await confirmation.clone().json())).toBe(200);
    const confirmed = await confirmation.json();
    expect(confirmed.version).toBe(3);
    expect(confirmed.state.positions[0]).toMatchObject({ id: positionId, quantity: '100.25', version: 2, priceObservedAt: null });
    const confirmationReplay = await call(confirm);
    expect(confirmationReplay.status).toBe(200);
    expect((await confirmationReplay.json()).version).toBe(3);
    expect((await call({ ...confirm, idempotencyKey: 'stale-confirmation' })).status).toBe(409);
    expect(await history()).toHaveLength(3);

    const obsolete = await call({ action: 'close_position', id: positionId, version: 1, expectedVersion: 1, idempotencyKey: 'stale-position' });
    expect(obsolete.status).toBe(409);
    const exported = await (await call({ action: 'export_json' })).json();
    const backup = JSON.parse(exported.backup);
    expect(backup.positions[0].quantity).toBe('100.25');
    expect(JSON.stringify(backup)).not.toContain('secret');
    const preview = (await (await call({ action: 'preview_import', backup })).json()).preview;
    expect(preview.valid, JSON.stringify(preview.issues)).toBe(true);
    expect((await call({ action: 'import_json', backup, expectedVersion: 3, idempotencyKey: 'blocked-replace' })).status).toBe(409);
    const current = (await (await call({ action: 'read' })).json()).state;
    expect(current.positions[0].quantity).toBe('100.25');
    const daily = createSnapshot(current, { id: crypto.randomUUID(), ownerId: owner, timestamp: new Date().toISOString(), reason: 'daily', idempotencyKey: 'detailed-export', detailed: true });
    await database.query('select insert_snapshot($1,$2,$3)', [owner, JSON.stringify(daily), 'detailed-export']);
    const detailedExport = await call({ action: 'export_json' });
    expect(detailedExport.status).toBe(200);
    const exportedHistory = JSON.parse((await detailedExport.json()).backup).snapshots;
    expect(exportedHistory.find((snapshot: { id: string }) => snapshot.id === daily.id).items).toEqual(daily.items);
  });

  it('persists an unlisted IPO, links a shared quote and exports its own fees', async () => {
    const ipoAccount = '88888888-8888-4888-8888-888888888888';
    const save = (input: Record<string, unknown>) => call(input, preferencesOwner);
    const initial = await (await save({ action: 'read' })).json();
    const account: Account = { id: ipoAccount, ownerId: preferencesOwner, name: 'IPO broker', kind: 'broker', address: null, valuationMode: 'detailed', source: 'manual', totalValueUsd: null, totalObservedAt: null, observationId: null, detailComplete: false, stale: false, archived: false, version: 0 };
    const accountResult = await (await save({ action: 'save_account', account, expectedVersion: initial.version, idempotencyKey: 'ipo-account' })).json();
    const now = new Date().toISOString();
    const position: Position = { id: '99999999-9999-4999-8999-999999999999', ownerId: preferencesOwner, accountId: ipoAccount, instrumentId: null, name: 'Example IPO', assetType: 'equity', kind: 'standard', direction: 'asset', quantity: '100', valuationMode: 'market', currency: 'USD', manualUnitPrice: null, manualTotalValue: null, chainId: null, protocol: null, pool: null, observedAt: now, priceObservedAt: now, observationId: null, source: 'manual', stale: false, note: '', unlockAt: null, locked: true, withdrawalRestriction: '', closed: false, version: 0, entryPrice: '10', feePercent: '5', profitFeePercent: '20' };
    const response = await save({ action: 'save_position', position, expectedVersion: accountResult.version, idempotencyKey: 'ipo-unlisted' });
    expect(response.status, JSON.stringify(await response.clone().json())).toBe(200);
    const unlisted = await response.json();
    expect((await history(preferencesOwner)).at(-1)!.valueUsd).toBe('950');
    const instrument = { id: 'yahoo:IPO', assetType: 'equity', name: 'IPO', symbol: 'IPO', currency: 'USD', quoteUnitFactor: '1', provider: 'yahoo', providerId: 'IPO', exchange: 'NMS', isin: null, chainId: null, contractAddress: null, native: false, iconUrl: null };
    const quote = { id: 'ipo-quote', instrumentId: instrument.id, currency: 'USD', price: '15', kind: 'delayed', source: 'Yahoo Finance', observedAt: now, fetchedAt: now, dataDate: null, stale: false };
    await database.query('select store_quotes($1,$2)', [JSON.stringify([quote]), JSON.stringify([instrument])]);
    const linkedResponse = await save({ action: 'save_position', position: { ...unlisted.state.positions[0], instrumentId: instrument.id }, expectedVersion: unlisted.version, idempotencyKey: 'ipo-listed' });
    expect(linkedResponse.status, JSON.stringify(await linkedResponse.clone().json())).toBe(200);
    expect((await history(preferencesOwner)).at(-1)!.valueUsd).toBe('1350');
    const exported = JSON.parse((await (await save({ action: 'export_json' })).json()).backup);
    expect(exported.positions[0]).toMatchObject({ entryPrice: position.entryPrice, feePercent: position.feePercent, profitFeePercent: position.profitFeePercent, locked: true, instrumentId: instrument.id });
    for (const patch of [{ entryPrice: '0' }, { entryPrice: null }, { feePercent: '101' }, { profitFeePercent: '-1' }, { locked: 'true' }, { valuationMode: 'manual_total', manualTotalValue: '1500', quantity: null }]) {
      await expect(database.query('update positions set data = data || $2::jsonb where id = $1', [position.id, JSON.stringify(patch)])).rejects.toThrow(/check constraint/);
    }
    expect((await (await save({ action: 'read' })).json()).state.positions[0]).toMatchObject({ quantity: '100', entryPrice: '10', feePercent: '5', profitFeePercent: '20', locked: true });
    const preview = await (await save({ action: 'preview_import', backup: exported })).json();
    expect(preview.preview.valid, JSON.stringify(preview.preview.issues)).toBe(true);
    const csvInstrument = { ...instrument, id: 'yahoo:CSV', symbol: 'CSV', providerId: 'CSV' };
    await database.query('select store_quotes($1,$2)', [JSON.stringify([{ ...quote, id: 'csv-quote', instrumentId: csvInstrument.id }]), JSON.stringify([csvInstrument])]);
    const current = await (await save({ action: 'read' })).json();
    const csv = positionsToCsv({ ...current.state, positions: [1, 2].map(index => ({ ...position, id: `csv-${index}`, instrumentId: csvInstrument.id })) });
    const csvResponse = await save({ action: 'import_csv', csv, selectedRows: ['csv-row-2', 'csv-row-3'], expectedVersion: current.version, idempotencyKey: 'listed-csv' });
    expect(csvResponse.status, JSON.stringify(await csvResponse.clone().json())).toBe(200);
    expect((await history(preferencesOwner)).at(-1)!.valueUsd).toBe('4050');
  });

  it('signs in with the password, keeps the session in the database and ends it on sign out or a new password', async () => {
    const server = (password: string) => {
      const handle = createHandler({ password }, realDatabase(database));
      return (input: Record<string, unknown>, cookie = '') => handle(new Request('https://portfolio.example/api', { method: 'POST', headers: { cookie }, body: JSON.stringify(input) }));
    };
    const post = server(PASSWORD);
    expect((await post({ action: 'read' })).status).toBe(401);
    expect((await post({ action: 'sign_in', password: 'not the password' })).status).toBe(401);
    const signIn = async () => (await post({ action: 'sign_in', password: PASSWORD })).headers.get('set-cookie')!.split(';')[0];
    const cookie = await signIn();
    const read = await post({ action: 'read' }, cookie);
    expect(read.status).toBe(200);
    // The instance's portfolio is the oldest one; this database holds several only to keep the scenarios apart.
    expect((await read.json()).profile.id).toBe((await database.query<{ id: string }>('select session_owner() id')).rows[0].id);
    expect((await database.query<{ stored: boolean }>('select exists(select 1 from sessions where token_hash=$1) stored', [cookie.split('=')[1]])).rows[0].stored).toBe(false);
    expect(read.headers.get('set-cookie')).toBeNull();
    // Using a session near the end of its lifetime leaves both the cookie and the stored deadline alone.
    const before = await database.query<{ expires_at: Date }>("update sessions set created_at=now()-interval '89 days', last_used_at=now()-interval '2 hours', expires_at=now()+interval '1 day' returning expires_at");
    const late = await post({ action: 'read' }, cookie);
    expect(late.status).toBe(200);
    expect(late.headers.get('set-cookie')).toBeNull();
    expect((await database.query('select expires_at from sessions')).rows).toEqual(before.rows);
    // A server restarted with another password no longer knows the session.
    expect((await server('a different long password')({ action: 'read' }, cookie)).status).toBe(401);
    expect((await post({ action: 'sign_out' }, cookie)).status).toBe(200);
    expect((await post({ action: 'read' }, cookie)).status).toBe(401);
    expect((await post({ action: 'sign_out' }, cookie)).headers.get('set-cookie')).toBeNull();
    const expired = await signIn();
    await database.query("update sessions set expires_at=now()-interval '1 second'");
    expect((await post({ action: 'read' }, expired)).status).toBe(401);
    const [phone, laptop] = [await signIn(), await signIn()];
    expect((await post({ action: 'sign_out_everywhere' }, phone)).status).toBe(200);
    expect((await post({ action: 'read' }, laptop)).status).toBe(401);
    expect((await database.query<{ count: number }>('select count(*)::int count from sessions')).rows[0].count).toBe(0);
  });

  it('restores a backup into a portfolio that has only recorded its own emptiness, and into no other', async () => {
    // A new instance a minute after its first start: the schedule has saved one snapshot of an empty portfolio.
    const fresh = await (await call({ action: 'read' }, second)).json();
    const dailyKey = `daily:${second}:${new Date().toISOString().slice(0, 10)}`;
    const emptyDay = createSnapshot(fresh.state, { id: crypto.randomUUID(), ownerId: second, timestamp: new Date().toISOString(), reason: 'daily', idempotencyKey: dailyKey, detailed: true });
    await database.query('select commit_portfolio($1,$2,$3,$4::jsonb,$5::jsonb,$6)', [second, fresh.version, dailyKey, JSON.stringify(fresh.state), JSON.stringify(emptyDay), 'daily']);
    await database.query("insert into portfolio_operations(owner_id,idempotency_key,action,result) values($1,'unrelated-request','test','{}')", [second]);
    const started = await (await call({ action: 'read' }, second)).json();
    expect(started.history).toEqual({ snapshots: true, holdings: false });
    const backup = JSON.parse((await (await call({ action: 'export_json' })).json()).backup);
    for (const point of backup.snapshots) point.timestamp = new Date(Date.parse(point.timestamp) - 86_400_000).toISOString();
    expect((await (await call({ action: 'preview_import', backup }, second)).json()).preview.canRestore).toBe(true);
    const restored = await call({ action: 'import_json', backup, expectedVersion: started.version, idempotencyKey: 'restore-into-new' }, second);
    expect(restored.status, JSON.stringify(await restored.clone().json())).toBe(200);
    const state = (await restored.json()).state;
    expect(state.accounts).toHaveLength(backup.accounts.length);
    expect(state.positions).toHaveLength(backup.positions.length);
    // The restored history replaces the snapshot of the empty portfolio and starts where the backup's did.
    const saved = await history(second) as unknown as { id: string; timestamp: string }[];
    expect(saved).toHaveLength(backup.snapshots.length);
    expect(saved.some(snapshot => snapshot.id === emptyDay.id)).toBe(false);
    expect(state.settings.observationStartedAt).toBe(saved[0].timestamp);
    const marker = (await database.query<{ last_daily_at: Date }>('select last_daily_at from profiles where id=$1', [second])).rows[0].last_daily_at;
    expect(marker.toISOString()).toBe(backup.snapshots.find((point: { reason: string }) => point.reason === 'daily').timestamp);
    expect((await database.query("select action from portfolio_operations where owner_id=$1 and idempotency_key='unrelated-request'", [second])).rows).toHaveLength(1);
    const current = await (await call({ action: 'read' }, second)).json();
    current.state.accounts[0].name = 'Wallet updated today';
    current.state.accounts[0].version++;
    const day = createSnapshot(current.state, { id: crypto.randomUUID(), ownerId: second, timestamp: emptyDay.timestamp, reason: 'daily', idempotencyKey: dailyKey, detailed: true });
    const daily = await database.query<{ commit_portfolio: { snapshotId: string; replayed: boolean } }>('select commit_portfolio($1,$2,$3,$4,$5,$6)', [second, current.version, dailyKey, JSON.stringify(current.state), JSON.stringify(day), 'daily']);
    expect(daily.rows[0].commit_portfolio).toMatchObject({ snapshotId: day.id, replayed: false });
    expect((await (await call({ action: 'read' }, second)).json()).state.accounts[0].name).toBe('Wallet updated today');
    // What it now holds is not replaced by another restore.
    const again = await call({ action: 'import_json', backup, expectedVersion: (await (await call({ action: 'read' }, second)).json()).version, idempotencyKey: 'restore-again' }, second);
    expect(again.status).toBe(409);
    expect((await again.json()).error.code).toBe('PORTFOLIO_NOT_EMPTY');
  });

  it('preserves zero-holding history after an empty account was deleted', async () => {
    const backup = JSON.parse((await (await call({ action: 'export_json' })).json()).backup);
    const account = { ...backup.accounts[0], id: crypto.randomUUID(), ownerId: deletedOwner, version: 0 };
    const saved = await (await call({ action: 'save_account', account, expectedVersion: 0, idempotencyKey: 'create-empty' }, deletedOwner)).json();
    const deleted = await (await call({ action: 'delete_account', id: account.id, version: 1, expectedVersion: saved.version, idempotencyKey: 'delete-empty' }, deletedOwner)).json();
    expect(deleted.state.accounts).toHaveLength(0);
    expect(deleted.history).toEqual({ snapshots: true, holdings: false });
    expect((await (await call({ action: 'preview_import', backup }, deletedOwner)).json()).preview.canRestore).toBe(false);
    expect((await call({ action: 'import_json', backup, expectedVersion: deleted.version, idempotencyKey: 'replace-empty-history' }, deletedOwner)).status).toBe(409);
    expect(await history(deletedOwner)).toHaveLength(2);
  });

  it('offers approved public metadata to an empty portfolio without exposing another portfolio\'s restored metadata', async () => {
    const instrument = { id: 'native:1', assetType: 'crypto', name: 'Ether', symbol: 'ETH', currency: 'USD', quoteUnitFactor: '1', provider: null, providerId: null, exchange: null, isin: null, chainId: '1', contractAddress: null, native: true, iconUrl: null };
    await database.query('select store_quotes($1,$2)', ['[]', JSON.stringify([instrument])]);
    await database.query('update profiles set restored_instruments=$1 where id=$2', [JSON.stringify([{ ...instrument, id: 'owner-private', name: 'Private restored asset' }]), owner]);
    const read = await call({ action: 'read' }, third);
    expect(read.status).toBe(200);
    const data = (await read.json()).state;
    expect(data.positions).toHaveLength(0);
    expect(data.instruments).toContainEqual(instrument);
    expect(data.instruments.some((row: { id: string }) => row.id === 'owner-private')).toBe(false);
    expect(data.quotes).toHaveLength(0);
  });
});
