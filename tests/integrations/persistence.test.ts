import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { PGlite } from '@electric-sql/pglite';
import { openTestDatabase } from '../database/harness.ts';
import { createHandler } from '../../src/lib/server/api.ts';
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

beforeAll(async () => {
  database = await openTestDatabase([owner, second, third, preferencesOwner]);
  await database.query('select public.bootstrap_operator($1)', [owner]);
  handler = createHandler({ supabaseUrl: 'https://project.supabase.co', anonKey: 'public', serviceRoleKey: 'secret', allowedOrigin: 'https://portfolio.example', cronSecret: 'scheduler-secret' }, async (input, init) => {
    const url = String(input);
    if (url.endsWith('/auth/v1/user')) return Response.json({ id: new Headers(init?.headers).get('authorization')?.replace('Bearer ', '') });
    const name = url.split('/').at(-1)!;
    const params = JSON.parse(String(init?.body ?? '{}'));
    const keys = Object.keys(params);
    try {
      const result = await database.query<{ result: unknown }>(`select public.${name}(${keys.map((key, index) => `${key} => $${index + 1}`).join(',')}) as result`, keys.map((key) => key !== 'p_snapshot_ids' && params[key] && typeof params[key] === 'object' ? JSON.stringify(params[key]) : params[key]));
      return Response.json(result.rows[0].result);
    } catch (error) { return Response.json({ message: (error as Error).message }, { status: 400 }); }
  });
}, 20_000);
afterAll(async () => { await database?.close(); });

const call = (input: Record<string, unknown>, caller = owner) => handler(new Request('https://edge.example', { method: 'POST', headers: { authorization: `Bearer ${caller}` }, body: JSON.stringify(input) }));

describe('HTTP to real PostgreSQL persistence', () => {
  it('persists clock settings in PostgreSQL without losing them on an older timezone-only save', async () => {
    const invitation = await (await call({ action: 'create_invitation' })).json();
    await call({ action: 'activate_invitation', token: invitation.token }, preferencesOwner);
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
  it('saves manual state, observes canonical valuation, and replays without duplicated history', async () => {
    const account: Account = { id: accountId, ownerId: owner, name: 'Bank', kind: 'bank', address: null, valuationMode: 'detailed', source: 'manual', totalValueUsd: null, totalObservedAt: null, observationId: null, detailComplete: true, stale: false, archived: false, version: 0 };
    const created = await call({ action: 'save_account', account, expectedVersion: 0, idempotencyKey: 'create-account' });
    expect(created.status, JSON.stringify(await created.clone().json())).toBe(200);
    const saved = await created.json();
    expect(saved.version).toBe(1);
    const position: Position = { id: positionId, ownerId: owner, accountId, instrumentId: null, name: 'USD cash', assetType: 'cash', kind: 'standard', direction: 'asset', quantity: '100.25', valuationMode: 'fx', currency: 'USD', manualUnitPrice: null, manualTotalValue: null, chainId: null, protocol: null, pool: null, observedAt: new Date().toISOString(), priceObservedAt: null, observationId: null, source: 'manual', stale: false, note: '', unlockAt: null, withdrawalRestriction: '', closed: false, version: 0 };
    const request = { action: 'save_position', position, expectedVersion: 1, idempotencyKey: 'create-position' };
    const inserted = await call(request);
    expect(inserted.status, JSON.stringify(await inserted.clone().json())).toBe(200);
    const valued = await inserted.json();
    expect(valued.version).toBe(2);
    expect(valued.state.snapshots.at(-1).valueUsd).toBe('100.25');
    const replay = await call(request);
    expect(replay.status).toBe(200);
    expect((await replay.json()).state.snapshots).toHaveLength(2);
    const obsolete = await call({ action: 'close_position', id: positionId, version: 1, expectedVersion: 1, idempotencyKey: 'stale-position' });
    expect(obsolete.status).toBe(409);
    const exported = await (await call({ action: 'export_json' })).json();
    const backup = JSON.parse(exported.backup);
    expect(backup.positions[0].quantity).toBe('100.25');
    expect(JSON.stringify(backup)).not.toContain('secret');
    const preview = (await (await call({ action: 'preview_import', backup })).json()).preview;
    expect(preview.valid, JSON.stringify(preview.issues)).toBe(true);
    expect((await call({ action: 'import_json', backup, expectedVersion: 2, idempotencyKey: 'blocked-replace' })).status).toBe(409);
    const current = (await (await call({ action: 'read' })).json()).state;
    expect(current.positions[0].quantity).toBe('100.25');
    const daily = createSnapshot(current, { id: crypto.randomUUID(), ownerId: owner, timestamp: new Date().toISOString(), reason: 'daily', idempotencyKey: 'detailed-export', detailed: true });
    await database.query('select insert_snapshot($1,$2,$3)', [owner, JSON.stringify(daily), 'detailed-export']);
    const detailedExport = await call({ action: 'export_json' });
    expect(detailedExport.status).toBe(200);
    const history = JSON.parse((await detailedExport.json()).backup).snapshots;
    expect(history.find((snapshot: { id: string }) => snapshot.id === daily.id).items).toEqual(daily.items);
  });

  it('lets an inactive OAuth user read access state and activate once without copying another portfolio', async () => {
    const inactive = await call({ action: 'read' }, second);
    expect(inactive.status).toBe(200);
    expect(await inactive.json()).toMatchObject({ state: null, version: 0, profile: { id: second, active: false, operator: false } });
    const issued = await (await call({ action: 'create_invitation' })).json();
    const activated = await call({ action: 'activate_invitation', token: issued.token }, second);
    expect(activated.status, JSON.stringify(await activated.clone().json())).toBe(200);
    expect(await activated.json()).toMatchObject({ state: { accounts: [], positions: [], snapshots: [] }, profile: { id: second, active: true, operator: false } });
    const replay = await call({ action: 'activate_invitation', token: issued.token }, second);
    expect(replay.status).toBe(409);
    expect((await replay.json()).error.code).toBe('INVITATION_INVALID');
    const next = await (await call({ action: 'create_invitation' })).json();
    const alreadyActive = await call({ action: 'activate_invitation', token: next.token }, second);
    expect(alreadyActive.status).toBe(409);
    expect((await alreadyActive.json()).error.code).toBe('PROFILE_ALREADY_ACTIVE');
    const invitation = await database.query<{ used_at: string | null }>('select used_at from invitations where id=$1', [next.invitation.id]);
    expect(invitation.rows[0].used_at).toBeNull();
  });

  it('offers approved public metadata before the new user holds it without exposing restored private metadata', async () => {
    const instrument = { id: 'native:1', assetType: 'crypto', name: 'Ether', symbol: 'ETH', currency: 'USD', quoteUnitFactor: '1', provider: null, providerId: null, exchange: null, isin: null, chainId: '1', contractAddress: null, native: true, iconUrl: null };
    await database.query('select store_quotes($1,$2)', ['[]', JSON.stringify([instrument])]);
    await database.query('update profiles set restored_instruments=$1 where id=$2', [JSON.stringify([{ ...instrument, id: 'owner-private', name: 'Private restored asset' }]), owner]);
    const invitation = await (await call({ action: 'create_invitation' })).json();
    const activated = await call({ action: 'activate_invitation', token: invitation.token }, third);
    expect(activated.status).toBe(200);
    const data = (await activated.json()).state;
    expect(data.positions).toHaveLength(0);
    expect(data.instruments).toContainEqual(instrument);
    expect(data.instruments.some((row: { id: string }) => row.id === 'owner-private')).toBe(false);
    expect(data.quotes).toHaveLength(0);
  });
});
