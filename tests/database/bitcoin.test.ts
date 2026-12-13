import { pbkdf2Sync } from 'node:crypto';
import { base58 } from '@scure/base';
import { HDKey } from '@scure/bip32';
import { expect, it } from 'vitest';
import { bitcoinAccountKey, bitcoinAddress } from '../../src/lib/domain/bitcoin.ts';
import { createSnapshot, evaluatePortfolio, exportPortfolioJson, newPosition, validateImport, validatePortfolio } from '../../src/lib/domain/index.ts';
import { buildAccount } from '../../src/lib/server/agent-tools.ts';
import type { StoredPortfolio } from '../../src/lib/server/types.ts';
import type { Database } from '../../src/lib/server/database.ts';
import { runRefresh } from '../../src/lib/server/refresh.ts';
import { applyMutation } from '../../src/lib/shared/operations.ts';
import { openTestDatabase } from './harness';
import { PASSWORD } from '../integrations/support.ts';

const owner = '00000000-0000-4000-8000-000000000001';
const seed = pbkdf2Sync('abandon '.repeat(11) + 'about', 'mnemonic', 2048, 64, 'sha512');
const root = HDKey.fromMasterSeed(seed);
const key = root.derive("m/84'/0'/0'");
const xpub = key.publicExtendedKey;
const ypub = HDKey.fromMasterSeed(seed, { private: 0x049d7878, public: 0x049d7cb2 }).derive("m/84'/0'/0'").publicExtendedKey;

it('validates account keys and derives the BIP84 receive and change addresses', () => {
  const decoded = bitcoinAccountKey(xpub);
  expect(bitcoinAccountKey(ypub)).toMatchObject({ xpub, format: 'nested-segwit' });
  expect(bitcoinAddress(decoded.key.deriveChild(0).deriveChild(0).publicKey!, 'native-segwit')).toBe('bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu');
  expect(bitcoinAddress(decoded.key.deriveChild(1).deriveChild(0).publicKey!, 'native-segwit')).toBe('bc1q8c6fshw2dlwun7ekn9qwf37cu2rn755upcp6el');
  expect(() => bitcoinAccountKey(key.privateExtendedKey)).toThrow(/account public key/);
  expect(() => bitcoinAccountKey(root.publicExtendedKey)).toThrow(/account public key/);
  expect(() => bitcoinAccountKey(xpub.slice(0, -1) + (xpub.endsWith('1') ? '2' : '1'))).toThrow(/account public key/);
});

it.each([
  { version: 0x049d7cb2, prefix: 'ypub', format: 'nested-segwit' },
  { version: 0x04b24746, prefix: 'zpub', format: 'native-segwit' }
])('recognizes $prefix keys that retained their original xpub checksum', ({ version, prefix, format }) => {
  const converted = base58.decode(xpub);
  new DataView(converted.buffer).setUint32(0, version);
  const input = base58.encode(converted);
  expect(input.startsWith(prefix)).toBe(true);
  expect(bitcoinAccountKey(input)).toMatchObject({ xpub, format, normalizedChecksum: true });
  converted[81] ^= 1;
  expect(() => bitcoinAccountKey(base58.encode(converted))).toThrow(/invalid checksum/);
});

it('stores one priced BTC balance after scanning both branches and retains it when the provider fails', async () => {
  const db = await openTestDatabase([owner]);
  try {
    const rpc: Database = async <T>(name: string, args: Record<string, unknown> = {}) => {
      const entries = Object.entries(args);
      const parameters = entries.map(([name], index) => `${name} => $${index + 1}`);
      const row = (await db.query<{ result: T }>(`select ${name}(${parameters.join(',')}) as result`, entries.map(([, value]) => value != null && typeof value === 'object' && !Array.isArray(value) ? JSON.stringify(value) : value))).rows[0];
      return row.result;
    };
    // JSONB array arguments and the quote RPC's text[] argument have different wire formats.
    const query: Database = (name, raw = {}) => rpc(name, Object.fromEntries(Object.entries(raw).map(([key, value]) =>
      [key, Array.isArray(value) && key !== 'p_instrument_ids' ? JSON.stringify(value) : value])));
    const load = () => query<StoredPortfolio>('get_portfolio', { p_owner_id: owner, p_history_details: true });
    const original = await load();
    const time = new Date().toISOString();
    const account = buildAccount({ kind: 'bitcoin', name: 'Example BTC wallet', bitcoinXpub: xpub }, original, time);
    const { state } = applyMutation(original, 'save_account', { account }, owner, time);
    expect(evaluatePortfolio(state).items[0].valueUsd).toBeNull();
    const duplicate = buildAccount({ kind: 'bitcoin', name: 'Same key', bitcoinXpub: ypub }, state, time);
    expect(() => applyMutation(state, 'save_account', { account: duplicate }, owner, time)).toThrow(/already tracked/);
    const idempotencyKey = 'add-btc';
    const snapshot = createSnapshot(state, { id: crypto.randomUUID(), ownerId: owner, timestamp: time, reason: 'manual', idempotencyKey, detailed: true });
    await query('commit_portfolio', {
      p_owner_id: owner, p_state: state, p_snapshot: snapshot, p_idempotency_key: idempotencyKey,
      p_expected_version: original.version, p_action: 'save_account'
    });

    const active = new Map([
      [bitcoinAddress(key.deriveChild(0).deriveChild(19).publicKey!, 'native-segwit'), { funded: 50_000_000, spent: 0 }],
      [bitcoinAddress(key.deriveChild(1).deriveChild(0).publicKey!, 'legacy'), { funded: 30_000_001, spent: 10_000_000 }],
      [bitcoinAddress(key.deriveChild(0).deriveChild(0).publicKey!, 'nested-segwit'), { funded: 15_000_000, spent: 15_000_000 }]
    ]);
    const config = { password: PASSWORD };
    const transport: typeof fetch = async input => {
      const url = new URL(String(input));
      if (url.hostname === 'coins.llama.fi') return Response.json({ coins: {
        'coingecko:bitcoin': { price: 60_000, timestamp: Math.floor(Date.now() / 1_000), symbol: 'BTC' }
      } });
      const address = url.pathname.split('/').at(-1)!;
      const balance = active.get(address);
      return Response.json({ address, chain_stats: {
        tx_count: balance ? 2 : 0, funded_txo_sum: balance?.funded ?? 0, spent_txo_sum: balance?.spent ?? 0
      } });
    };
    const result = await runRefresh(owner, 'manual', { accountId: account.id }, query, config, transport);
    expect(result.status).toBe('complete');
    const synced = await load();
    expect(synced.positions).toHaveLength(1);
    expect(synced.positions[0]).toMatchObject({ quantity: '0.70000001', source: 'bitcoin' });
    expect(synced.observations[0].bitcoinFormats).toEqual(['legacy', 'nested-segwit', 'native-segwit']);
    expect(evaluatePortfolio(synced).valueUsd).toBe('42000.0006');
    expect(validateImport(JSON.parse(exportPortfolioJson(synced, owner))).issues).toEqual([]);

    await db.exec("update refresh_runs set started_at = started_at - interval '2 minutes'");
    const failed = await runRefresh(owner, 'manual', { accountId: account.id }, query, config,
      async () => new Response(null, { status: 429 }));
    expect(failed.errors).toEqual([expect.objectContaining({ source: 'bitcoin', code: 'bitcoin_rate_limited', accountId: account.id })]);
    expect((await load()).positions).toEqual(synced.positions);

    const save = async (action: string, payload: Record<string, unknown>) => {
      const current = await query<StoredPortfolio>('get_portfolio', { p_owner_id: owner, p_mode: 'latest' });
      const edit = applyMutation(current, action, payload, owner);
      const idempotencyKey = crypto.randomUUID();
      const point = createSnapshot(edit.state, { id: crypto.randomUUID(), ownerId: owner, timestamp: new Date().toISOString(), reason: edit.reason, idempotencyKey });
      await query('commit_portfolio', { p_owner_id: owner, p_state: edit.state, p_snapshot: point, p_idempotency_key: idempotencyKey,
        p_expected_version: current.version, p_action: action, p_observations: edit.observations });
    };
    const bank = buildAccount({ kind: 'bank', name: 'Bank' }, synced, time);
    await save('save_account', { account: { ...bank, observationId: 'unknown' } });
    await save('save_account', { account: { ...synced.accounts[0], source: 'manual' } });
    const manual = await load();
    const transfer = { position: { ...manual.positions[0], accountId: bank.id } };
    expect(applyMutation(manual, 'save_position', transfer, owner).state.observations).toEqual(synced.observations);
    await save('save_position', transfer);
    const exported = JSON.parse(exportPortfolioJson(await load(), owner));
    expect(validateImport(exported).issues).toEqual([]);
    expect(exported.observations).toEqual(synced.observations);
    exported.positions[0].observationId = exported.observations[0].id;
    expect(validateImport(exported).issues.length).toBeGreaterThan(0);
  } finally {
    await db.close();
  }
}, 30_000);

it('keeps a Bitcoin wallet by hand like an EVM wallet, then scans it, keeping its key either way', async () => {
  const db = await openTestDatabase([owner]);
  try {
    const rpc: Database = async <T>(name: string, args: Record<string, unknown> = {}) => {
      const entries = Object.entries(args);
      const parameters = entries.map(([name], index) => `${name} => $${index + 1}`);
      const row = (await db.query<{ result: T }>(`select ${name}(${parameters.join(',')}) as result`, entries.map(([, value]) => value != null && typeof value === 'object' && !Array.isArray(value) ? JSON.stringify(value) : value))).rows[0];
      return row.result;
    };
    const load = () => rpc<StoredPortfolio>('get_portfolio', { p_owner_id: owner, p_history_details: true });
    const save = async (patch: Record<string, unknown>, key: string) => {
      const before = await load();
      const time = new Date().toISOString();
      const account = buildAccount(patch, before, time);
      const { state } = applyMutation(before, 'save_account', { account }, owner, time);
      const snapshot = createSnapshot(state, { id: crypto.randomUUID(), ownerId: owner, timestamp: time, reason: 'manual', idempotencyKey: key, detailed: true });
      await rpc('commit_portfolio', { p_owner_id: owner, p_state: state, p_snapshot: snapshot, p_idempotency_key: key, p_expected_version: before.version, p_action: 'save_account' });
      return (await load()).accounts.find(row => row.id === account.id)!;
    };

    // By hand: the key stays, no explorer is asked, and one net value counts.
    const manual = await save({ kind: 'bitcoin', name: 'Hardware BTC', bitcoinXpub: xpub, sync: 'manual', valuation: 'account_total', totalValueUsd: '5000' }, 'manual-btc');
    expect(manual).toMatchObject({ source: 'manual', valuationMode: 'account_total', totalValueUsd: '5000', bitcoinXpub: xpub, bitcoinScanMode: 'auto' });
    expect(evaluatePortfolio(await load()).valueUsd).toBe('5000');
    const offline = await runRefresh(owner, 'manual', {}, rpc, { password: PASSWORD }, async () => { throw new Error('No explorer for a wallet kept by hand'); });
    expect(offline.errors ?? []).not.toContainEqual(expect.objectContaining({ source: 'bitcoin' }));
    expect(() => buildAccount({ id: manual.id, bitcoinXpub: ypub }, { accounts: [manual] } as unknown as StoredPortfolio, new Date().toISOString())).toThrow(/Create a new account/);

    // Scanning: the scan owns the balance, so the hand-entered total goes.
    const scanned = await save({ id: manual.id, sync: 'bitcoin', valuation: 'detailed' }, 'scan-btc');
    expect(scanned).toMatchObject({ source: 'bitcoin', valuationMode: 'detailed', totalValueUsd: null, totalObservedAt: null, bitcoinXpub: xpub });
    await expect(db.exec(`update accounts set data = jsonb_set(data, '{valuationMode}', '"account_total"') where id = '${manual.id}'`)).rejects.toThrow(/accounts_bitcoin_check/);

    // There is no pause: a sync is on until the wallet turns manual again, which keeps its key.
    await expect(db.exec(`update accounts set data = data || '{"syncPaused": true}' where id = '${manual.id}'`)).rejects.toThrow(/accounts_sync_paused_check/);
    expect(await save({ id: manual.id, sync: 'manual' }, 'manual-again')).toMatchObject({ source: 'manual', bitcoinXpub: xpub });
    await save({ id: manual.id, sync: 'bitcoin' }, 'scan-again');

    // A scanned wallet holds only its scanned balance; manual positions are closed first.
    const portfolio = await load();
    const position = { ...newPosition({ id: crypto.randomUUID(), ownerId: owner, accountId: manual.id, name: 'BTC by hand', observedAt: new Date().toISOString() }), assetType: 'crypto' as const, kind: 'defi' as const, protocol: 'Wallet', valuationMode: 'manual_total' as const, manualTotalValue: '10' };
    expect(validatePortfolio({ ...portfolio, positions: [position] }).map(issue => issue.message)).toContain('Close existing manual positions before enabling Bitcoin sync');
  } finally {
    await db.close();
  }
}, 30_000);
