import { describe, expect, it } from 'vitest';
import { newInstrument, newObservation, newPosition } from '../../src/lib/domain/records.ts';
import { exportPortfolioJson, remapImport, validateImport } from '../../src/lib/domain/transfer.ts';
import { evaluatePortfolio } from '../../src/lib/domain/valuation.ts';
import type { Account, Observation } from '../../src/lib/domain/types.ts';
import type { Database } from '../../src/lib/server/database.ts';
import { runRefresh } from '../../src/lib/server/refresh.ts';
import type { ServerConfig, StoredPortfolio } from '../../src/lib/server/types.ts';

const ownerId = '11111111-1111-4111-8111-111111111111';
const address = '0x' + '1'.repeat(40);
const token = '0x' + '2'.repeat(40);
const blockHash = '0x' + '3'.repeat(64);
const old = new Date(Date.now() - 86400_000).toISOString();
const finalized = Math.floor(Date.now() / 1000) - 600;
const wordZero = '0x' + '0'.repeat(64);

function portfolio() {
  const account: Account = { id: crypto.randomUUID(), ownerId, kind: 'evm', address, name: 'Sender', valuationMode: 'detailed',
    source: 'debank', totalValueUsd: '60205', totalObservedAt: null, observationId: crypto.randomUUID(), stale: false, detailComplete: false,
    archived: false, version: 1 };
  const observation = newObservation({ id: account.observationId!, ownerId, accountId: account.id, source: 'debank',
    observedAt: old, fetchedAt: old, parserVersion: 'debank-dom-v5', sourceAge: 'just now', totalValueUsd: account.totalValueUsd });
  const instrument = newInstrument({ id: 'wb', assetType: 'crypto', symbol: 'WBTC', name: 'Wrapped Bitcoin', provider: 'defillama',
    providerId: 'ethereum:' + token, chainId: '1', contractAddress: token });
  const direct = newPosition({ id: crypto.randomUUID(), ownerId, accountId: account.id, name: 'WBTC', assetType: 'crypto', chainId: '1',
    source: 'debank', instrumentId: instrument.id, observedAt: old, observationId: observation.id, quantity: '1.25',
    valuationMode: 'market', sourceValueUsd: '60000' });
  const bridge = { ...direct, id: crypto.randomUUID(), kind: 'defi' as const, protocol: 'Unichain Bridge', pool: 'Locked', locked: true,
    quantity: '0.002', sourceValueUsd: '100' };
  const native = newPosition({ ...direct, id: crypto.randomUUID(), name: 'ETH', sourceValueUsd: undefined, valuationMode: 'manual_total', manualTotalValue: '5', instrumentId: null,
    privateInstrument: newInstrument({ id: 'eth', assetType: 'crypto', name: 'ETH', symbol: 'ETH', chainId: '1', native: true }) });
  const recipient: Account = { ...account, id: crypto.randomUUID(), name: 'Recipient', address: '0x' + '4'.repeat(40), source: 'manual',
    observationId: null, totalValueUsd: null };
  const usdt = newPosition({ id: crypto.randomUUID(), ownerId, accountId: recipient.id, name: 'USDT', quantity: '31000', observedAt: old });
  const state: StoredPortfolio = { version: 1, accounts: [account, recipient], positions: [direct, bridge, native, usdt],
    instruments: [instrument], observations: [observation], quotes: [], snapshots: [], settings: { timezone: 'UTC', observationStartedAt: null } };
  return { state, account, direct, bridge, native, usdt };
}

async function sync(state: StoredPortfolio, opts: { tokenResult?: string; decimals?: string; nativeResult?: string; network?: string; time?: number; confirmed?: boolean; sourceAge?: string; rendererError?: boolean } = {}) {
  const writes: Observation[][] = [];
  const methods: string[] = [];
  const time = opts.time ?? finalized;
  const rpc: Database = async <T>(name: string, params: Record<string, unknown> = {}) => {
    if (name === 'get_wallet_scan') throw new Error('Journal offline in this balance reconciliation scenario');
    if (name === 'get_portfolio') return structuredClone(state) as T;
    if (name === 'acquire_refresh') return { status: 'acquired', runId: 'run', leaseToken: 'lease' } as T;
    if (name === 'reserve_browser_attempt') return { status: 'acquired', attemptId: 'attempt' } as T;
    if (name === 'commit_portfolio') {
      writes.push(params.p_observations as Observation[]);
      Object.assign(state, params.p_state);
    }
    return false as T;
  };
  const config: ServerConfig = { password: 'test', renderer: { name: 'chrome', walletLimit: null, dailyLimitSeconds: null, async render() {
    const html = opts.rendererError ? 'Captcha' : `<div class="HeaderInfo_address__a">${address}</div>
      <div class="ChainPopover_chainLable__a ChainPopover_isSelected__a"><span class="ChainPopover_chainLableText__a">All Chain</span></div>
      <div class="HeaderInfo_totalAssetInner__a">$0</div><p>Data updated ${opts.sourceAge ?? 'just now'}</p>${opts.confirmed ? 'No assets found' : ''}`;
    return { html, finalUrl: null, browserMs: 10 };
  } } };
  const result = await runRefresh(ownerId, 'manual', { accountId: state.accounts[0].id }, rpc, config, async (url, init) => {
    expect(String(url)).toBe('https://eth.drpc.org');
    const { method, params, id } = JSON.parse(String(init?.body));
    methods.push(method);
    let result;
    if (method === 'eth_chainId') result = opts.network ?? '0x1';
    else if (method === 'eth_getBlockByNumber') {
      expect(params).toEqual(['finalized', false]);
      result = { hash: blockHash, number: '0x4d2', timestamp: '0x' + time.toString(16) };
    } else if (method === 'eth_call') {
      if (params[0].data === '0x313ce567') {
        expect(params[1]).toEqual({ blockHash, requireCanonical: true });
        result = opts.decimals ?? '0x';
      } else {
        expect(params).toEqual([{ to: token, data: '0x70a08231' + address.slice(2).padStart(64, '0') }, { blockHash, requireCanonical: true }]);
        result = opts.tokenResult ?? wordZero;
      }
    } else {
      expect(method).toBe('eth_getBalance');
      expect(params).toEqual([address, { blockHash, requireCanonical: true }]);
      result = opts.nativeResult ?? '0x0';
    }
    return Response.json({ id, jsonrpc: '2.0', result });
  });
  return { writes, methods, result };
}

describe('reconciliation after an ambiguous DeBank zero', () => {
  it('closes direct holdings at the same finalized block, keeps bridge exposure and the original remainder, and preserves its evidence on restore', async () => {
    const { state, account, direct, bridge, native, usdt } = portfolio();
    const { writes, methods, result } = await sync(state);
    expect(methods.filter(method => method === 'eth_call' || method === 'eth_getBalance')).toEqual(['eth_call', 'eth_getBalance']);
    expect(result).toMatchObject({ status: 'partial', errors: [{ code: 'onchain_balances_confirmed' }] });
    expect(writes[0]).toHaveLength(2);
    expect(writes[0][0]).toMatchObject({ positionId: direct.id, observedAt: new Date(finalized * 1000).toISOString(), totalValueUsd: '0',
      onchainBalance: { quantity: '0', debankObservationId: account.observationId, previousQuantity: '1.25', previousValueUsd: '60000', chainId: '1', blockHash, blockNumber: 1234, contractAddress: token } });
    for (const position of [direct, native]) {
      expect(state.positions.find(row => row.id === position.id)).toMatchObject({ closed: true, quantity: '0', version: 2 });
    }
    expect(state.positions.find(row => row.id === bridge.id)).toEqual(bridge);
    expect(state.accounts[0]).toMatchObject({ stale: true, totalValueUsd: '60205', observationId: account.observationId, unverifiedZeroAt: expect.any(String) });
    const value = evaluatePortfolio(state);
    expect(value.valueUsd).toBe('31200');
    expect(value.items.find(row => row.positionId === bridge.id)).toMatchObject({ stale: true, staleSyncedAmount: true, valueUsd: '100' });
    expect(value.items.find(row => row.kind === 'unallocated')).toMatchObject({ valueUsd: '100', stale: true, observedAt: old });
    expect(value.items.find(row => row.positionId === usdt.id)?.valueUsd).toBe('31000');
    expect((await sync(state)).writes).toEqual([]);
    const restored = validateImport(JSON.parse(exportPortfolioJson(state, ownerId)));
    expect(restored.issues).toEqual([]);
    const remapped = remapImport(restored.data!, crypto.randomUUID(), () => crypto.randomUUID());
    expect(evaluatePortfolio(remapped).valueUsd).toBe(value.valueUsd);
    expect((await sync(state, { confirmed: true })).result.status).toBe('complete');
    expect(state.accounts[0].unverifiedZeroAt).toBeUndefined();
    expect(evaluatePortfolio(state).valueUsd).toBe('31000');
    expect(state.observations.filter(row => row.onchainBalance?.quantity === '0')).toHaveLength(2);
  });

  it.each([{ tokenResult: '0x', nativeResult: '0x' }, { tokenResult: '0x' + '0'.repeat(63) + '1', nativeResult: '0x' },
    { network: '0xa' }, { time: finalized - 7200 }])('retains unverified holdings and makes the unresolved discrepancy visible for %j', async options => {
    const { state } = portfolio();
    const original = structuredClone(state.positions);
    const { result, writes } = await sync(state, options);
    expect(writes).toEqual([[]]);
    expect(result).toMatchObject({ status: 'partial', errors: [{ code: 'zero_unverified' }] });
    expect(state.positions).toEqual(original);
    expect(state.accounts[0].unverifiedZeroAt).toBeDefined();
    expect(evaluatePortfolio(state).valueUsd).toBe('91205');
  });

  it('uses a verified partial balance and reopens a returned token once, without changing the unitemized remainder', async () => {
    const { state, direct, native } = portfolio();
    const padded = (n: number) => '0x' + n.toString(16).padStart(64, '0');
    const check = async (units: number, offset: number) => {
      await sync(state, { tokenResult: padded(units), decimals: padded(2), nativeResult: '0x', time: finalized + offset });
      const value = evaluatePortfolio(state);
      expect(value.items.find(row => row.kind === 'unallocated')?.valueUsd).toBe('100');
      expect(state.positions.find(row => row.id === native.id)?.quantity).toBe(native.quantity);
      return value.items.find(row => row.positionId === direct.id);
    };
    expect(await check(50, 0)).toMatchObject({ quantity: '0.5', valueUsd: '24000' });
    expect(await check(0, 20)).toBeUndefined();
    expect(await check(75, 40)).toMatchObject({ quantity: '0.75', valueUsd: '36000' });
    const saved = state.observations.length;
    await check(75, 60);
    expect(state.observations).toHaveLength(saved);
    const backup = validateImport(JSON.parse(exportPortfolioJson(state, ownerId)));
    expect(backup.issues).toEqual([]);
    const restored = remapImport(backup.data!, crypto.randomUUID(), () => crypto.randomUUID());
    expect(evaluatePortfolio(restored).valueUsd).toEqual(evaluatePortfolio(state).valueUsd);
  });

  it('rejects a source observation older than a finalized balance check, even without the discrepancy flag', async () => {
    const { state } = portfolio();
    await sync(state, { time: Math.floor(Date.now() / 1000) - 30 });
    delete state.accounts[0].unverifiedZeroAt;
    const { writes, result } = await sync(state, { confirmed: true, sourceAge: '2 mins ago' });
    expect(writes).toEqual([]);
    expect(result).toMatchObject({ errors: [{ code: 'older_source_observation' }] });
  });

  it('keeps the bridge settlement when the page is older or has no usable source age, and accepts a later source', async () => {
    const { state, account, bridge } = portfolio();
    const recent = new Date(Date.now() - 30_000).toISOString();
    state.observations.push(newObservation({ id: crypto.randomUUID(), ownerId, accountId: account.id, positionId: bridge.id,
      source: 'debank', observedAt: recent, fetchedAt: recent, parserVersion: 'unichain-withdrawal-v1', bridgeSettlement: {
        transactionHash: blockHash, withdrawalHash: blockHash, blockHash, blockNumber: 5, address, contractAddress: token,
        paidQuantity: '0.002', previousQuantity: '0.002', previousValueUsd: '100', debankObservationId: account.observationId!
      } }));
    expect((await sync(state, { confirmed: true, sourceAge: '2 mins ago' })).result).toMatchObject({ errors: [{ code: 'older_source_observation' }] });
    expect((await sync(state, { confirmed: true, sourceAge: '' })).result).toMatchObject({ errors: [{ code: 'source_age_unknown' }] });
    expect((await sync(state, { confirmed: true })).result.status).toBe('complete');
  });

  it('does not treat a renderer failure as a reported zero', async () => {
    const { state } = portfolio();
    const { writes, methods, result } = await sync(state, { rendererError: true });
    expect(result).toMatchObject({ status: 'partial', errors: [{ code: 'source_blocked' }] });
    expect(methods).not.toContain('eth_call');
    expect(methods).not.toContain('eth_getBalance');
    expect(writes).toEqual([]);
    expect(state.accounts[0].unverifiedZeroAt).toBeUndefined();
  });
});
