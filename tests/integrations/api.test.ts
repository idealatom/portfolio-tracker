import { describe, expect, it, vi } from 'vitest';
import type { ServerConfig, StoredPortfolio } from '../../src/lib/server/types.ts';
import { createSnapshot, exportPortfolioJson, validateImport } from '../../src/lib/domain/index.ts';
import type { Account } from '../../src/lib/domain/types.ts';
import { PASSWORD, SESSION, stubHandler } from './support.ts';
import { cloudflareRenderer } from '../../src/lib/server/renderer.ts';

const owner = '11111111-1111-4111-8111-111111111111';
const accountId = '22222222-2222-4222-8222-222222222222';
const config = { password: PASSWORD };
const empty = (): StoredPortfolio => ({ accounts: [], positions: [], instruments: [], quotes: [], observations: [], snapshots: [], settings: { timezone: 'UTC', observationStartedAt: null }, version: 0 });
const account = (): Account => ({ id: accountId, ownerId: owner, name: 'Savings', kind: 'bank', address: null, valuationMode: 'detailed', source: 'manual', totalValueUsd: null, totalObservedAt: null, observationId: null, detailComplete: true, stale: false, archived: false, version: 0 });

function harness(state = empty(), options: { signedIn?: boolean; replayAction?: string; config?: ServerConfig; rpc?: (name: string, body: Record<string, unknown>) => Response | undefined } = {}) {
  const writes: { name: string; body: Record<string, unknown> }[] = [];
  const handler = stubHandler(options.config ?? config, async (input, init) => {
    const url = String(input);
    const name = url.split('/').at(-1)!;
    const body = JSON.parse(String(init?.body ?? '{}'));
    const response = options.rpc?.(name, body);
    if (response) return response;
    if (name === 'resolve_session') return Response.json(options.signedIn === false ? null : { ownerId: owner });
    if (name === 'create_session') { writes.push({ name, body }); return Response.json({ ownerId: owner }); }
    if (name === 'get_portfolio' || name === 'get_backup_portfolio') return Response.json(state);
    if (name === 'get_refresh_status') return Response.json(null);
    if (name === 'get_history_status') return Response.json({ snapshots: state.snapshots.length > 0, holdings: state.snapshots.some((snapshot) => snapshot.totalCount > 0) });
    if (name === 'get_operation_result') return Response.json(options.replayAction ? { action: options.replayAction } : null);
    writes.push({ name, body });
    return Response.json({ version: 1, snapshotId: 'snapshot' });
  });
  const call = (body: unknown, headers: Record<string, string> = {}, address = '192.0.2.1') => {
    const json = JSON.stringify(body);
    return handler(new Request('https://edge.example', { method: 'POST', headers: { cookie: SESSION.cookie, 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(json)), ...headers }, body: json }), address);
  };
  return { call, writes, handler };
}

describe('authenticated portfolio endpoint', () => {
  it('rejects anonymous and unauthorized origins before database access', async () => {
    const { handler, call, writes } = harness();
    expect((await handler(new Request('https://edge.example', { method: 'POST', body: '{"action":"read"}' }))).status).toBe(401);
    expect((await call({ action: 'read' }, { origin: 'https://attacker.example' })).status).toBe(403);
    expect(writes).toHaveLength(0);
  });

  it('never trusts a caller supplied portfolio owner', async () => {
    const { call } = harness();
    const response = await call({ action: 'read', ownerId: 'someone-else' });
    expect(response.status).toBe(400);
    expect((await response.json()).error.code).toBe('INVALID_REQUEST');
  });

  it('creates canonical snapshots on the server and ignores submitted totals', async () => {
    const { call, writes } = harness();
    const response = await call({ action: 'save_account', account: account(), expectedVersion: 0, idempotencyKey: 'request-create-account-1', snapshot: { valueUsd: '999999' } });
    expect(response.status).toBe(200);
    const commit = writes.find((write) => write.name === 'commit_portfolio')!;
    expect(commit.body.p_owner_id).toBe(owner);
    expect(commit.body.p_snapshot).toMatchObject({ valueUsd: '0', ownerId: owner });
    expect((commit.body.p_state as ReturnType<typeof empty>).accounts[0]).toMatchObject({ version: 1, ownerId: owner });
  });

  it('rejects optimistic conflicts before a write', async () => {
    const state = empty();
    state.version = 2;
    const { call, writes } = harness(state);
    expect((await call({ action: 'save_account', account: account(), expectedVersion: 0, idempotencyKey: 'conflict' })).status).toBe(409);
    expect(writes).toHaveLength(0);
  });

  it('cannot replace current public FX through a user mutation', async () => {
    const { call, writes } = harness();
    expect((await call({ action: 'save_quote', quote: { kind: 'fx', price: '100' } })).status).toBe(400);
    expect(writes).toHaveLength(0);
  });

  it('rejects automatic DeBank mode on a server without a browser for it', async () => {
    const { call, writes } = harness();
    expect((await call({ action: 'save_account', account: { ...account(), kind: 'evm', address: '0x' + '1'.repeat(40), source: 'debank' }, expectedVersion: 0, idempotencyKey: 'gate-1' })).status).toBe(409);
    expect(writes).toHaveLength(0);
  });

  it('renames an existing DeBank wallet even when the provider is not configured', async () => {
    const wallet: Account = {
      ...account(), kind: 'evm', address: '0x' + 'a'.repeat(40), source: 'debank', version: 1,
      totalValueUsd: '125', totalObservedAt: '2026-10-01T00:00:00Z'
    };
    const { call, writes } = harness({ ...empty(), accounts: [wallet], version: 3 });
    const response = await call({
      action: 'save_account', account: { ...wallet, name: 'Renamed wallet' }, expectedVersion: 3, idempotencyKey: 'rename-debank'
    });
    expect(response.status).toBe(200);
    expect(writes).toHaveLength(1);
    expect(writes[0].name).toBe('commit_portfolio');
    expect((writes[0].body.p_state as StoredPortfolio).accounts).toEqual([{ ...wallet, name: 'Renamed wallet', version: 2 }]);
  });

  it('keeps an invalid input from reaching mutation RPCs', async () => {
    const { call, writes } = harness();
    expect((await call({ action: 'save_account', account: { ...account(), name: '' }, expectedVersion: 0, idempotencyKey: 'invalid' })).status).toBe(422);
    expect(writes).toHaveLength(0);
  });

  it('replays a committed request without applying an outdated edit twice', async () => {
    const state = empty();
    state.version = 5;
    const { call, writes } = harness(state, { replayAction: 'save_account' });
    const response = await call({ action: 'save_account', account: account(), expectedVersion: 0, idempotencyKey: 'already-committed' });
    expect(response.status).toBe(200);
    expect((await response.json()).version).toBe(5);
    expect(writes).toHaveLength(0);
  });

  it('replays a concurrent duplicate that commits between the state and operation reads', async () => {
    let committed = false;
    let writes = 0;
    const saved = { ...empty(), version: 1, accounts: [{ ...account(), version: 1 }] };
    const handler = stubHandler(config, async (input) => {
      const name = String(input).split('/').at(-1);
      if (name === 'resolve_session') return Response.json({ ownerId: owner });
      if (name === 'get_refresh_status') return Response.json(null);
      if (name === 'get_history_status') return Response.json({ snapshots: false, holdings: false });
      if (name === 'get_portfolio' || name === 'get_operation_result') {
        const result = name === 'get_portfolio' ? committed ? saved : empty() : committed ? { action: 'save_account' } : null;
        // Another request atomically commits after this read, before the next one.
        committed = true;
        return Response.json(result);
      }
      writes += 1;
      return Response.json({ version: 1 });
    });
    const response = await handler(new Request('https://edge.example', {
      method: 'POST', headers: { cookie: SESSION.cookie },
      body: JSON.stringify({ action: 'save_account', account: account(), expectedVersion: 0, idempotencyKey: 'concurrent-duplicate' })
    }));
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ version: 1, state: { accounts: saved.accounts } });
    expect(writes).toBe(0);
  });

  it('deletes an account through its own database call with the account left out of the state', async () => {
    const state = { ...empty(), version: 3, accounts: [{ ...account(), version: 2, archived: true }] };
    const { call, writes } = harness(state);
    const response = await call({ action: 'delete_account', id: accountId, version: 2, expectedVersion: 3, idempotencyKey: 'delete-account-1' });
    expect(response.status).toBe(200);
    expect(writes.map((write) => write.name)).toEqual(['delete_account']);
    expect(writes[0].body).toMatchObject({ p_owner_id: owner, p_account_id: accountId, p_expected_version: 3, p_snapshot: { reason: 'archive', ownerId: owner } });
    expect((writes[0].body.p_state as StoredPortfolio).accounts).toEqual([]);
  });

  it('explains database limits instead of a generic failure', async () => {
    const failing = (message: string, code = 'P0001') => harness(empty(), { rpc: (name) => name === 'commit_portfolio' ? Response.json({ code, message }, { status: 400 }) : undefined });
    const save = (handler: ReturnType<typeof harness>) => handler.call({ action: 'save_account', account: account(), expectedVersion: 0, idempotencyKey: 'limit-1' });
    const limit = await save(failing('POSITION_LIMIT_REACHED'));
    expect(limit.status).toBe(422);
    expect((await limit.json()).error).toMatchObject({ code: 'POSITION_LIMIT_REACHED', message: expect.stringContaining('up to 200') });
    const duplicate = await save(failing('duplicate key value violates unique constraint "accounts_owner_id_normalized_address_key"', '23505'));
    expect((await duplicate.json()).error).toMatchObject({ code: 'ADDRESS_EXISTS', message: expect.stringContaining('Restore or delete') });
  });

  it('gives unknown database and server failures a reference that is also logged', async () => {
    const logged: unknown[][] = [];
    const original = console.error;
    console.error = (...args: unknown[]) => { logged.push(args); };
    try {
      const refused = harness(empty(), { rpc: (name) => name === 'commit_portfolio' ? Response.json({ code: '23514', message: 'new row violates check constraint "accounts_check3"' }, { status: 400 }) : undefined });
      const response = await refused.call({ action: 'save_account', account: account(), expectedVersion: 0, idempotencyKey: 'refused-1' });
      expect(response.status).toBe(503);
      const { error } = await response.json();
      const reference = /reference ([\da-f]{8})/.exec(error.message)![1];
      expect(error).toMatchObject({ code: 'DATABASE_ERROR', message: expect.stringContaining('nothing was changed') });
      expect(logged.some(entry => entry.includes(reference) && entry.includes('commit_portfolio'))).toBe(true);
      const broken = harness(empty(), { rpc: (name) => { if (name === 'get_history_status') throw new TypeError('boom'); return undefined; } });
      const failed = await (await broken.call({ action: 'read' })).json();
      expect(failed.error).toMatchObject({ code: 'SERVICE_UNAVAILABLE', message: expect.stringMatching(/reference [\da-f]{8}\)\. Reload/) });
    } finally { console.error = original; }
  });

  it('tells an agent that sends its access token to the app endpoint where to connect', async () => {
    const { call, writes } = harness();
    const response = await call({ action: 'read' }, { authorization: `Bearer ptk_${'a'.repeat(64)}` });
    expect(response.status).toBe(401);
    expect((await response.json()).error.message).toMatch(/only with the MCP endpoint.*\/mcp/);
    expect(writes).toHaveLength(0);
  });

  it('tells an agent what to do when a tool fails unexpectedly', async () => {
    const original = console.error;
    console.error = () => {};
    try {
      const { handler } = harness(empty(), { rpc: (name) => {
        if (name === 'resolve_agent_token') return Response.json({ id: 'token', ownerId: owner, access: 'write' });
        if (name === 'get_portfolio') throw new TypeError('boom');
        return undefined;
      } });
      const response = await handler(new Request('https://portfolio.example/mcp', { method: 'POST', headers: { authorization: `Bearer ptk_${'a'.repeat(64)}`, 'content-type': 'application/json', 'mcp-protocol-version': '2025-06-18' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'get_portfolio', arguments: {} } }) }));
      const { result } = await response.json();
      expect(result.isError).toBe(true);
      expect(result.content[0].text).toMatch(/^Something went wrong on the server \(reference [\da-f]{8}\)\. Call get_portfolio/);
    } finally { console.error = original; }
  });

  it('does not let the same idempotency key authorize a different operation', async () => {
    const { call, writes } = harness(empty(), { replayAction: 'archive_account' });
    expect((await call({ action: 'save_account', account: account(), expectedVersion: 0, idempotencyKey: 'already-committed' })).status).toBe(409);
    expect(writes).toHaveLength(0);
  });

  it('serves the wallet journal to the signed-in session', async () => {
    const activity = { events: [], scans: [], nextBefore: null };
    const { call } = harness(empty(), { rpc: (name, body) => {
      if (name === 'get_wallet_activity') {
        expect(body.p_owner_id).toBe(owner);
        return Response.json(activity);
      }
    } });
    const response = await call({ action: 'wallet_activity' });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(activity);
  });

  it('keeps a browser without a valid session away from portfolio data', async () => {
    const { call, writes } = harness(empty(), { signedIn: false });
    for (const action of ['read', 'export_json', 'sign_out_everywhere']) {
      const response = await call({ action });
      expect(response.status).toBe(401);
      expect((await response.json()).error.code).toBe('UNAUTHORIZED');
    }
    expect(writes).toHaveLength(0);
  });

  it('does not offer the scheduled refresh as an action', async () => {
    const { call, writes } = harness();
    expect((await call({ action: 'cron' })).status).toBe(400);
    expect(writes).toHaveLength(0);
  });

  it('does not let the browser select the scheduler refresh trigger', async () => {
    const { call, writes } = harness();
    expect((await call({ action: 'refresh', trigger: 'cron' })).status).toBe(400);
    expect(writes).toHaveLength(0);
  });

  it('finishes an FX refresh after store_quotes succeeds with an empty HTTP 204 response', async () => {
    const data = empty();
    const { call, writes } = harness(data, { rpc: (name, body) => {
      if (name === 'acquire_refresh') return Response.json({ status: 'acquired', runId: 'run', leaseToken: 'lease' });
      if (name === 'claim_quote_refresh') return Response.json(true);
      if (name === 'rates?base=USD&expand=providers') return Response.json([{ base: 'USD', quote: 'EUR', rate: '0.8', date: new Date().toISOString().slice(0, 10) }]);
      if (name === 'store_quotes') {
        data.quotes = body.p_quotes as StoredPortfolio['quotes'];
        return new Response(null, { status: 204 });
      }
    } });
    const response = await call({ action: 'refresh' });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ refresh: { status: 'complete', errors: [] } });
    expect(data.quotes).toContainEqual(expect.objectContaining({ currency: 'EUR', price: '1.25' }));
    expect(writes.find((write) => write.name === 'commit_portfolio')?.body.p_snapshot).toMatchObject({ reason: 'refresh' });
    expect(writes.find((write) => write.name === 'finish_refresh')?.body).toMatchObject({ p_status: 'success', p_errors: [] });
  });

  it('keeps persisted wallet results in an app-open refresh response', async () => {
    const errors = [{ source: 'debank', accountId, code: 'frequency', retryAfter: '2026-10-10T00:46:00Z' }];
    const { call } = harness(empty(), { rpc: (name) => {
      if (name === 'acquire_refresh') return Response.json({ status: 'acquired', runId: 'open-run', leaseToken: 'lease' });
      if (name === 'claim_quote_refresh') return Response.json(false);
      if (name === 'get_refresh_status') return Response.json({ status: 'success', runId: 'open-run', errors: [], accountErrors: errors });
    } });
    const response = await call({ action: 'refresh', trigger: 'open' });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ refresh: { status: 'complete', errors: [], accountErrors: errors } });
  });

  it('commits a DeBank observation after browser accounting returns HTTP 204', async () => {
    const data = empty();
    const address = `0x${'1'.repeat(40)}`;
    data.accounts = [{ ...account(), version: 1, kind: 'evm', address, valuationMode: 'account_total', source: 'debank', totalValueUsd: '100', totalObservedAt: '2026-10-01T00:00:00.000Z' }];
    const { call, writes } = harness(data, {
      config: { ...config, renderer: cloudflareRenderer({ accountId: 'a'.repeat(32), apiToken: 'test-token' }) },
      rpc: (name) => {
        if (name === 'acquire_refresh') return Response.json({ status: 'acquired', runId: 'run', leaseToken: 'lease' });
        if (name === 'reserve_browser_attempt') return Response.json({ status: 'acquired', attemptId: 'attempt' });
        if (name === 'content?cacheTTL=0') return Response.json({ success: true, result: `<main><div class="HeaderInfo_address__test">${address}</div><div class="HeaderInfo_totalAssetInner__test">$0.00</div><div class="ChainPopover_chainLable__test ChainPopover_isSelected__test"><div class="ChainPopover_chainLableText__test">All Chain</div></div><p>Data updated just now</p><p>No assets found</p></main>` }, { headers: { 'x-browser-ms-used': '1000' } });
        if (name === 'finish_browser_attempt') return new Response(null, { status: 204 });
      }
    });
    const response = await call({ action: 'refresh', accountId });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ refresh: { status: 'complete', errors: [] } });
    const commit = writes.find((write) => write.name === 'commit_portfolio')?.body;
    expect(commit?.p_snapshot).toMatchObject({ valueUsd: '0', reason: 'refresh' });
    expect(commit?.p_observations).toEqual([expect.objectContaining({ accountId, source: 'debank', totalValueUsd: '0' })]);
    expect(writes.find((write) => write.name === 'finish_refresh')?.body).toMatchObject({ p_status: 'success', p_errors: [] });
  });
});

describe('bounded portfolio export', () => {
  const fixture = () => {
    const data = empty();
    const timestamp = '2026-10-01T00:00:00.000Z';
    data.accounts = [{ ...account(), version: 1, kind: 'evm', address: `0x${'1'.repeat(40)}`, valuationMode: 'account_total', totalValueUsd: '100', totalObservedAt: timestamp }];
    data.snapshots = Array.from({ length: 23 }, (_, index) => createSnapshot(data, { id: crypto.randomUUID(), ownerId: owner, timestamp, reason: 'manual', idempotencyKey: `export-${index}` }));
    data.snapshots.splice(5, 0, createSnapshot(data, { id: crypto.randomUUID(), ownerId: owner, timestamp, reason: 'manual', idempotencyKey: 'compact-export', detailed: false }));
    return data;
  };

  it('preserves same-time history through bounded ID batches while skipping compact snapshot details', async () => {
    const data = fixture();
    let reads = 0;
    const batches: string[][] = [];
    const { call } = harness(data, { rpc: (name, body) => {
      if (name === 'get_backup_portfolio') {
        reads += 1;
        expect(body.p_owner_id).toBe(owner);
        return Response.json({ ...data, snapshots: data.snapshots.map((snapshot) => ({ ...snapshot, items: [] })) });
      }
      if (name === 'get_snapshot_items') {
        expect(body.p_owner_id).toBe(owner);
        const ids = body.p_snapshot_ids as string[];
        batches.push(ids);
        return Response.json(data.snapshots.filter((snapshot) => ids.includes(snapshot.id)).reverse().flatMap((snapshot) => snapshot.items.map((item) => ({ snapshotId: snapshot.id, item: { ...item, token: 'must-not-export' } }))));
      }
    } });
    const response = await call({ action: 'export_json' });
    expect(response.status).toBe(200);
    const backup = (await response.json()).backup;
    const restored = JSON.parse(backup);
    expect(reads).toBe(1);
    expect(batches.map((ids) => ids.length)).toEqual([20, 3]);
    expect(restored.snapshots).toEqual(data.snapshots);
    expect(validateImport(restored).issues).toEqual([]);
    expect(backup).not.toContain('must-not-export');
  });

  it('returns an error instead of a partial backup when a later batch fails', async () => {
    const data = fixture();
    let pages = 0;
    const { call } = harness(data, { rpc: (name, body) => {
      if (name === 'get_backup_portfolio') return Response.json({ ...data, snapshots: data.snapshots.map((snapshot) => ({ ...snapshot, items: [] })) });
      if (name === 'get_snapshot_items') {
        if (++pages === 2) return Response.json({ message: 'Snapshot read failed.' }, { status: 400 });
        return Response.json(data.snapshots.filter((snapshot) => (body.p_snapshot_ids as string[]).includes(snapshot.id)).flatMap((snapshot) => snapshot.items.map((item) => ({ snapshotId: snapshot.id, item }))));
      }
    } });
    const response = await call({ action: 'export_json' });
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ error: { code: 'DATABASE_ERROR' } });
  });

  it('exports and previews CSV without loading snapshot history', async () => {
    const { call, writes } = harness(empty(), { rpc: (name, body) => {
      if (name === 'get_portfolio' && (body.p_history_from !== 'infinity' || body.p_history_to !== '-infinity')) return Response.json({ message: 'Historical reads are unavailable.' }, { status: 400 });
    } });
    const response = await call({ action: 'export_csv' });
    expect(response.status).toBe(200);
    const { csv } = await response.json();
    expect(csv).toContain('account_name');
    const preview = await call({ action: 'preview_csv', csv });
    expect(preview.status).toBe(200);
    expect(await preview.json()).toEqual({ preview: { positions: [], issues: [], duplicates: [] } });
    expect(writes).toHaveLength(0);
  });

  it('rejects cumulative history larger than 64 MiB even when every batch is smaller', async () => {
    const data = fixture();
    data.snapshots = Array.from({ length: 40 }, () => ({ ...data.snapshots[0], id: crypto.randomUUID(), items: [] }));
    const { call } = harness(data, { rpc: (name, body) => {
      if (name === 'get_snapshot_items') return Response.json((body.p_snapshot_ids as string[]).flatMap((snapshotId) => [0, 1].map((index) => ({ snapshotId, item: { key: `large-${index}`, name: 'x'.repeat(900 * 1024) } }))));
    } });
    const response = await call({ action: 'export_json' });
    expect(response.status).toBe(413);
    expect(await response.json()).toMatchObject({ error: { code: 'EXPORT_TOO_LARGE' } });
  }, 10_000);

  it.each([['canonical backup metadata', 1], ['restore request envelope', -128]] as const)('includes %s in the restorable size limit', async (_label, overflow) => {
    const data = empty();
    data.accounts = [{ ...account(), version: 1 }];
    data.positions = [{ id: crypto.randomUUID(), ownerId: owner, accountId, instrumentId: null, name: 'USD cash', assetType: 'cash', kind: 'standard', direction: 'asset', quantity: '1', valuationMode: 'fx', currency: 'USD', manualUnitPrice: null, manualTotalValue: null, chainId: null, protocol: null, pool: null, observedAt: '2026-10-01T00:00:00.000Z', priceObservedAt: null, observationId: null, source: 'manual', stale: false, note: '', unlockAt: null, withdrawalRestriction: '', closed: false, version: 1 }];
    const encoder = new TextEncoder();
    const limit = 64 * 1024 * 1024;
    const padding = limit + overflow - encoder.encode(exportPortfolioJson(data, owner)).byteLength;
    data.positions[0].note = '€'.repeat(Math.floor(padding / 3)) + 'x'.repeat(padding % 3);
    expect(encoder.encode(JSON.stringify(data)).byteLength).toBeLessThan(limit);
    const backupBytes = encoder.encode(exportPortfolioJson(data, owner)).byteLength;
    const envelopeBytes = JSON.stringify({ action: 'import_json', backup: null, expectedVersion: Number.MAX_SAFE_INTEGER, idempotencyKey: 'x'.repeat(128) }).length - 4;
    expect(backupBytes).toBe(limit + overflow);
    expect(backupBytes + envelopeBytes).toBeGreaterThan(limit);
    const { call } = harness(data);
    const response = await call({ action: 'export_json' });
    expect(response.status).toBe(413);
    expect(await response.json()).toMatchObject({ error: { code: 'EXPORT_TOO_LARGE' } });
  }, 10_000);

  it('rejects unexpected snapshot IDs instead of leaking uncaptured history', async () => {
    const { call } = harness(fixture(), { rpc: (name) => {
      if (name === 'get_snapshot_items') return Response.json([{ snapshotId: crypto.randomUUID(), item: { name: 'Another portfolio' } }]);
    } });
    const response = await call({ action: 'export_json' });
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ error: { code: 'DATABASE_ERROR' } });
  });
});

describe('fast commits', () => {
  it('reads two days of history to commit and sends none back, reading further only when those days are empty', async () => {
    for (const recent of [true, false]) {
      const state = empty();
      if (recent) state.snapshots = [createSnapshot(state, { id: crypto.randomUUID(), ownerId: owner, timestamp: new Date().toISOString(), reason: 'manual', idempotencyKey: 'latest', detailed: false })];
      const reads: Record<string, unknown>[] = [];
      const { call, writes } = harness(state, { rpc: (name, body) => { if (name === 'get_portfolio') reads.push(body); return undefined; } });
      const before = Date.now();
      expect((await call({ action: 'save_account', account: account(), expectedVersion: 0, idempotencyKey: `fast-commit-${recent}` })).status).toBe(200);
      const from = Date.parse(reads[0].p_history_from as string);
      expect(before - from).toBeGreaterThanOrEqual(2 * 86_400_000 - 1000);
      expect(before - from).toBeLessThan(2 * 86_400_000 + 60_000);
      if (!recent) expect(reads[1]).toEqual({ p_owner_id: owner });
      // The reply carries the new state without history.
      expect(reads.at(-1)).toEqual({ p_owner_id: owner, p_history_from: 'infinity', p_history_to: '-infinity' });
      expect(reads).toHaveLength(recent ? 2 : 3);
      const commit = writes.find(write => write.name === 'commit_portfolio')!;
      expect((commit.body.p_state as { snapshots: unknown[] }).snapshots).toEqual([]);
      expect((commit.body.p_snapshot as { carryOnly: boolean }).carryOnly).toBe(recent);
    }
  });
});

describe('the app\'s current state', () => {
  const NO_HISTORY = { p_history_from: 'infinity', p_history_to: '-infinity' };
  /** A portfolio whose database read honours the history range, as get_portfolio does, and logs each RPC. */
  function ranged() {
    const state = empty();
    state.accounts = [account()];
    state.snapshots = [createSnapshot(state, { id: crypto.randomUUID(), ownerId: owner, timestamp: new Date().toISOString(), reason: 'manual', idempotencyKey: 'only', detailed: false })];
    const log: { name: string; body: Record<string, unknown>; event: 'start' | 'end' }[] = [];
    let refresh: Record<string, unknown> | null = { status: 'success', runId: 'run-1', errors: [] };
    const test = harness(state, { rpc: (name, body) => {
      log.push({ name, body, event: 'start' });
      const value = name === 'get_portfolio' ? { ...state, snapshots: body.p_history_from === 'infinity' ? [] : state.snapshots }
        : name === 'get_refresh_status' ? refresh : undefined;
      if (value === undefined) return undefined;
      return new Response(new ReadableStream({ async start(controller) {
        await new Promise((resolve) => setTimeout(resolve, 5));
        log.push({ name, body, event: 'end' });
        controller.enqueue(new TextEncoder().encode(JSON.stringify(value)));
        controller.close();
      } }), { headers: { 'content-type': 'application/json' } });
    } });
    return { ...test, state, log, setRefresh: (value: typeof refresh) => { refresh = value; } };
  }

  it('reads the state without history, with what the app needs to know about it, and a tag', async () => {
    const { call, log } = ranged();
    const body = await (await call({ action: 'read' })).json();
    expect(body.state.snapshots).toEqual([]);
    expect(body.state.accounts).toHaveLength(1);
    expect(body).toMatchObject({ version: 0, history: { snapshots: true, holdings: false }, profile: { id: owner }, refresh: { runId: 'run-1' }, tag: expect.stringMatching(/^[\da-f]{64}$/) });
    expect(log.filter((entry) => entry.event === 'start' && entry.name === 'get_portfolio').map((entry) => entry.body)).toEqual([{ p_owner_id: owner, ...NO_HISTORY }]);
  });

  it('answers a poll that has the current state with the refresh status alone', async () => {
    const { call, state, setRefresh } = ranged();
    const first = await (await call({ action: 'read' })).json();
    const poll = await call({ action: 'read', known: first.tag });
    expect(await poll.json()).toEqual({ unchanged: true, refresh: first.refresh });
    // The refresh status is sent with every poll and does not count as a change.
    setRefresh({ status: 'partial', runId: 'run-2', errors: [{ source: 'fx', code: 'fx_unavailable' }] });
    expect(await (await call({ action: 'read', known: first.tag })).json()).toEqual({ unchanged: true, refresh: { status: 'partial', runId: 'run-2', errors: [{ source: 'fx', code: 'fx_unavailable' }] } });
    state.settings = { ...state.settings, timezone: 'Asia/Bangkok' };
    const changed = await (await call({ action: 'read', known: first.tag })).json();
    expect(changed.state.settings.timezone).toBe('Asia/Bangkok');
    expect(changed.tag).not.toBe(first.tag);
    expect(await (await call({ action: 'read', known: 'some-other-tag' })).json()).toMatchObject({ state: { settings: { timezone: 'Asia/Bangkok' } }, tag: changed.tag });
  });

  it('reads the state, refresh status and history status in parallel, with the session read once', async () => {
    const { call, log } = ranged();
    await call({ action: 'read' });
    const reads = ['get_portfolio', 'get_refresh_status', 'get_history_status'];
    const firstEnd = log.findIndex((entry) => entry.event === 'end');
    expect(log.slice(0, firstEnd).filter((entry) => reads.includes(entry.name)).map((entry) => entry.name).sort()).toEqual([...reads].sort());
    expect(log.filter((entry) => entry.event === 'start' && entry.name === 'resolve_session')).toHaveLength(1);
  });

  it('still reads a chart\'s range with its history, with the session read once', async () => {
    const { call, log } = ranged();
    const from = new Date(Date.now() - 30 * 86_400_000).toISOString();
    const body = await (await call({ action: 'read', from })).json();
    expect(body.state.snapshots).toHaveLength(1);
    expect(body).not.toHaveProperty('tag');
    expect(log.filter((entry) => entry.event === 'start' && entry.name === 'resolve_session')).toHaveLength(1);
    expect(log.find((entry) => entry.name === 'get_portfolio')!.body).toEqual({ p_owner_id: owner, p_history_from: from });
  });

  it('replies to a change with the new state without history and a tag a later poll can use', async () => {
    const { call, log, state } = ranged();
    const saved = await (await call({ action: 'save_account', account: { ...account(), name: 'Renamed', version: 0 }, expectedVersion: 0, idempotencyKey: 'rename-account' })).json();
    expect(saved).toMatchObject({ state: { snapshots: [] }, history: { snapshots: true }, tag: expect.stringMatching(/^[\da-f]{64}$/) });
    expect(log.filter((entry) => entry.event === 'start' && entry.name === 'get_portfolio').at(-1)!.body).toEqual({ p_owner_id: owner, ...NO_HISTORY });
    // The mock's stored state did not change, so the reply is the state a poll would get.
    expect(saved.state.accounts).toEqual(state.accounts);
    expect(await (await call({ action: 'read', known: saved.tag })).json()).toMatchObject({ unchanged: true });
  });
});

describe('change-column history', () => {
  it('reads daily snapshots and market prices together, without the portfolio state', async () => {
    const calls: { name: string; body: Record<string, unknown> }[] = [];
    const snapshots = [{ timestamp: '2026-11-13T00:10:00.000Z', items: [{ positionId: 'p', name: 'ETH', assetType: 'crypto', currency: 'USD', unitPrice: '2000', fxRate: '1' }] }];
    const prices = { eth: [[1794614400, '2000']] };
    const { call } = harness(empty(), { rpc: (name, body) => {
      calls.push({ name, body });
      if (name === 'get_position_history') return Response.json(snapshots);
      if (name === 'get_price_history') return Response.json(prices);
      return undefined;
    } });
    const response = await call({ action: 'position_history', from: '2026-10-13' });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ snapshots, prices });
    const range = { p_owner_id: owner, p_from: '2026-10-13T00:00:00.000Z' };
    expect(calls.filter(entry => entry.name !== 'resolve_session')).toEqual([{ name: 'get_position_history', body: range }, { name: 'get_price_history', body: range }]);
  });

  it('rejects a missing or malformed start before reading', async () => {
    const calls: string[] = [];
    const { call } = harness(empty(), { rpc: (name) => { calls.push(name); return undefined; } });
    for (const from of [undefined, 'yesterday', '2026-13-45']) {
      const response = await call({ action: 'position_history', from });
      expect(response.status).toBe(400);
      expect((await response.json()).error.code).toBe('INVALID_REQUEST');
    }
    expect(calls.filter(name => name !== 'resolve_session')).toEqual([]);
  });
});

describe('password sign-in', () => {
  const signIn = (call: ReturnType<typeof harness>['call'], password: unknown) => call({ action: 'sign_in', password }, { cookie: '' });

  it('opens a session with the password and keeps its token in a cookie scripts cannot read', async () => {
    const { call, writes } = harness();
    const response = await signIn(call, PASSWORD);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ state: { accounts: [] }, profile: { id: owner } });
    const cookie = response.headers.get('set-cookie')!;
    expect(cookie).toMatch(/^portfolio_session=[\da-f]{64}; Path=\/; HttpOnly; SameSite=Strict; Max-Age=7776000; Secure$/);
    const session = writes.find(write => write.name === 'create_session')!;
    // The database holds a hash, never the token the browser sends.
    expect(session.body.p_token_hash).toMatch(/^[\da-f]{64}$/);
    expect(cookie).not.toContain(session.body.p_token_hash as string);
  });

  it('does not mark the cookie secure on a plain local address', async () => {
    const { handler } = harness();
    const response = await handler(new Request('http://localhost:3000/api', { method: 'POST', body: JSON.stringify({ action: 'sign_in', password: PASSWORD }) }));
    expect(response.headers.get('set-cookie')).not.toContain('Secure');
  });

  it('reserves large request bodies for signed-in clients', async () => {
    const { call } = harness(empty(), { signedIn: false });
    const response = await call({ action: 'sign_in', password: PASSWORD, padding: ' '.repeat(8192) });
    expect(response.status).toBe(400);
    expect(response.headers.get('set-cookie')).toBeNull();
  });

  it('honours session revocation between admitting a file upload and processing it', async () => {
    let admitted = false;
    const { call } = harness(empty(), { rpc: name => {
      if (name !== 'resolve_session') return;
      const session = admitted ? null : { ownerId: owner };
      admitted = true;
      return Response.json(session);
    } });
    const response = await call({ action: 'preview_csv', csv: 'USD,1\n'.repeat(1600) });
    expect(response.status).toBe(401);
    expect((await response.json()).error.code).toBe('UNAUTHORIZED');
  });

  it('refuses a wrong password and pauses sign-in after repeated failures, the right password included', async () => {
    const { call, writes } = harness();
    for (let attempt = 0; attempt < 5; attempt++) {
      const response = await signIn(call, attempt % 2 ? 'wrong password' : undefined);
      expect(response.status).toBe(401);
      expect((await response.json()).error.code).toBe('WRONG_PASSWORD');
      expect(response.headers.get('set-cookie')).toBeNull();
    }
    const paused = await signIn(call, PASSWORD);
    expect(paused.status).toBe(429);
    expect(Number(paused.headers.get('retry-after'))).toBeGreaterThan(0);
    expect((await paused.json()).error.code).toBe('TOO_MANY_ATTEMPTS');
    expect(writes).toHaveLength(0);
    const otherDevice = await call({ action: 'sign_in', password: PASSWORD }, { cookie: '' }, '192.0.2.2');
    expect(otherDevice.status).toBe(200);
    expect((await signIn(call, PASSWORD)).status).toBe(429);
    const later = Date.now() + 61 * 60_000;
    const clock = vi.spyOn(Date, 'now').mockReturnValue(later);
    try {
      expect((await signIn(call, 'mistyped')).status).toBe(401);
      expect((await signIn(call, PASSWORD)).status).toBe(200);
    } finally { clock.mockRestore(); }
  });

  it('ends this session on sign out and every session on request', async () => {
    const { call, writes } = harness();
    const out = await call({ action: 'sign_out' });
    expect(out.headers.get('set-cookie')).toMatch(/^portfolio_session=; .*Max-Age=0/);
    expect(writes.map(write => write.name)).toEqual(['end_session']);
    const everywhere = await call({ action: 'sign_out_everywhere' });
    expect(everywhere.status).toBe(200);
    expect(writes.map(write => write.name)).toEqual(['end_session', 'end_all_sessions']);
  });

  it('refuses to start with a short password', () => {
    expect(() => stubHandler({ password: 'short' }, async () => Response.json(null))).toThrow(/at least 12 characters/);
  });
});
