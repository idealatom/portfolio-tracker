import { expect, it } from 'vitest';
import { HDKey } from '@scure/bip32';
import {
  compositionKey, createSnapshot, evaluatePortfolio, exportPortfolioJson, newInstrument, newObservation, newPosition, parsePositionCsv,
  positionsToCsv, previewImport, validateImport, validatePortfolio, type Account, type PortfolioData, type Position
} from '#lib/domain/index.ts';
import { applyMutation, RequestError } from '#lib/shared/operations.ts';
import { positionTrends } from '#lib/components/display.ts';
import { portfolioTools } from '#lib/server/agent-tools.ts';
import { runRefresh } from '#lib/server/refresh.ts';
import type { Database } from '#lib/server/database.ts';

const id = () => crypto.randomUUID();
const ownerId = id();
const now = '2026-12-12T12:00:00.000Z';
const base: Account = {
  id: id(), ownerId, name: 'Test broker', kind: 'broker', address: null, source: 'manual', valuationMode: 'detailed',
  totalValueUsd: null, totalObservedAt: null, observationId: null, detailComplete: false, stale: false, archived: false, version: 1
};
const wallet: Account = { ...base, id: id(), kind: 'evm', address: '0x' + '1'.repeat(40), name: 'Wallet',
  valuationMode: 'account_total', totalValueUsd: '100', totalObservedAt: now, observationId: id() };
const position = (fields: Partial<Position> = {}) => newPosition({
  id: id(), ownerId, accountId: base.id, name: 'Cash', observedAt: now, quantity: '100', ...fields
});
const state = (accounts: Account[] = [base], positions: Position[] = []): PortfolioData => ({
  accounts, positions, instruments: [], quotes: [], snapshots: [], observations: [], settings: { timezone: 'UTC', observationStartedAt: null }
});
const walletObservation = newObservation({ id: wallet.observationId!, accountId: wallet.id, ownerId,
  observedAt: now, fetchedAt: now, source: 'manual', totalValueUsd: '100', parserVersion: 'manual-v1' });
const amount = (data: PortfolioData) => evaluatePortfolio(data, now).valueUsd;

it('preserves the price scale of a private stock in CSV', () => {
  const p = position({ name: 'ABC', assetType: 'equity', valuationMode: 'manual_price', manualUnitPrice: '200',
    privateInstrument: newInstrument({ id: id(), assetType: 'equity', name: 'ABC', symbol: 'ABC', exchange: 'TEST', quoteUnitFactor: '0.01' }) });
  const before = state([base], [p]);
  expect(amount(before)).toBe('200');
  const read = parsePositionCsv(positionsToCsv(before), state());
  expect(read.issues).toEqual([]);
  expect(amount(state([base], read.positions))).toBe('200');
  expect(read.scaleWarnings).toEqual({});
  const legacy = positionsToCsv(before).split('\r\n').map(line => line.split(',').slice(0, -5).join(',')).join('\n');
  const preview = parsePositionCsv(legacy, state());
  expect(preview.issues).toEqual([]);
  expect(preview.scaleWarnings[preview.positions[0].id]).toContain('20000 USD');
});

it('refuses manual CSV rows for a synced DeBank wallet', () => {
  const csv = positionsToCsv(state([wallet], [position({accountId:wallet.id})]));
  const target = state([{ ...wallet, source: 'debank', valuationMode: 'detailed', totalObservedAt: null }]);
  target.observations.push({ ...walletObservation, source: 'debank', sourceAge: 'just now' });
  expect(amount(target)).toBe('100');
  expect(parsePositionCsv(csv, target).issues.length).toBeGreaterThan(0);
});

it('moving a manual holding to a detailed account keeps its JSON restorable', () => {
  const p = position({ accountId: wallet.id, observationId: wallet.observationId });
  const before = state([wallet, base], [p]);
  before.observations.push(walletObservation);
  const issues = (data: PortfolioData) => validateImport(JSON.parse(exportPortfolioJson(data, ownerId, now))).issues;
  expect(issues(before)).toEqual([]);
  const next = applyMutation(before, 'save_position', { position: { ...p, accountId: base.id } }, ownerId, now).state;
  expect(issues(next)).toEqual([]);
});

it.each([true, false])('repairs a moved manual position in an old backup (old account present: %s)', present => {
  const data = state(present ? [base, wallet] : [base], [position({ observationId: wallet.observationId })]);
  if (present) data.observations.push(walletObservation);
  const backup = JSON.parse(exportPortfolioJson(data, ownerId, now));
  expect(previewImport(backup)).toMatchObject({ valid: true, repairedLinks: 1, positions: 1 });
  const restored = validateImport(backup).data!;
  expect(restored.positions[0].observationId).toBeNull();
  expect(restored.observations).toEqual(data.observations);
  expect(backup.positions[0].observationId).toBe(wallet.observationId);
  expect(amount(restored)).toEqual(amount(data));
  backup.accounts[0].observationId = wallet.observationId;
  expect(previewImport(backup).valid).toBe(false);
});

it('repairs a stale link after the new account switched to sync and closed its manual rows', () => {
  const other = { ...wallet, id: id(), address: '0x' + '2'.repeat(40), source: 'debank' as const, observationId: null, totalValueUsd: null };
  const data = state([wallet, other], [position({ accountId: other.id, observationId: wallet.observationId, closed: true })]);
  data.observations.push(walletObservation);
  const backup = JSON.parse(exportPortfolioJson(data, ownerId, now));
  expect(previewImport(backup)).toMatchObject({ valid: true, repairedLinks: 1 });
  backup.positions[0].closed = false;
  expect(validateImport(backup).issues).toContainEqual(expect.objectContaining({ message: expect.stringContaining('DeBank') }));
});

it('binds manual observations to server records only', () => {
  const saved = applyMutation(state([]), 'save_account', { account: { ...base, observationId: 'unknown' } }, ownerId, now).state;
  expect(saved.accounts[0].observationId).toBeNull();
  const next = applyMutation(saved, 'save_account', { account: { ...saved.accounts[0], observationId: id() } }, ownerId, now).state;
  expect(next.accounts[0].observationId).toBeNull();
});

it('closed historical rows do not prevent disconnecting Binance', () => {
  const account: Account = { ...base, kind: 'exchange', source: 'binance', binanceUid: '1234', totalObservedAt: now };
  const before = state([account], [position({ name: 'USD', pool: 'Spot', source: 'binance', quantity: '0', closed: true })]);
  expect(validatePortfolio(before)).toEqual([]);
  const next = applyMutation(before, 'save_account', { account: { ...account, source: 'manual' } }, ownerId, now).state;
  expect(next.accounts[0].source).toBe('manual');
});

it('a manual net total can be replaced by the DeBank source selected in the UI', () => {
  const before = state([wallet]);
  before.observations.push(walletObservation);
  const account = { ...wallet, source: 'debank', valuationMode: 'detailed', totalValueUsd: null };
  const next = applyMutation(before, 'save_account', { account }, ownerId, now, { walletLimit: null }).state;
  expect(next.accounts[0].source).toBe('debank');
});

it('CSV keeps a deposit separate from cash', () => {
  const csv = positionsToCsv(state([base], [position({ kind: 'bank_deposit' })]));
  expect(parsePositionCsv(csv, state()).positions[0].kind).toBe('bank_deposit');
});

it('a custom coin exported as CSV has a usable identity on import', () => {
  const p = position({ name: 'Bitcoin', assetType: 'crypto', valuationMode: 'manual_price', manualUnitPrice: '20',
    privateInstrument: newInstrument({ id: id(), assetType: 'crypto', symbol: 'BTC', name: 'Bitcoin', provider: 'coingecko', providerId: 'bitcoin' }) });
  const before = state([base], [p]);
  expect(validatePortfolio(before)).toEqual([]);
  expect(parsePositionCsv(positionsToCsv(before), state()).issues).toEqual([]);
});

async function refresh(cursor: number) {
  const eth = newInstrument({ id: 'defillama:1:native', name: 'ETH', symbol: 'ETH', assetType: 'crypto',
    provider: 'defillama', providerId: 'coingecko:ethereum', chainId: '1', native: true });
  const bitcoin: Account = { ...base, id: id(), kind: 'bitcoin', source: 'bitcoin', name: 'Watch only',
    bitcoinXpub: HDKey.fromMasterSeed(new Uint8Array(32).fill(1)).derive("m/84'/0'/0'").publicExtendedKey,
    bitcoinScanMode: 'auto', totalObservedAt: new Date().toISOString() };
  const saved = state([base, bitcoin], [position({ assetType: 'crypto', instrumentId: eth.id, name: 'ETH', valuationMode: 'market' })]);
  saved.instruments.push(eth);
  expect(validatePortfolio(saved)).toEqual([]);
  const calls: string[] = [], completed: string[] = [];
  const rpc: Database = async <T>(name: string, params: Record<string, unknown> = {}) => {
    if (name === 'acquire_refresh') return { status: 'acquired', cursor, leaseToken: id(), runId: id() } as T;
    if (name === 'get_portfolio') return structuredClone({ ...saved, version: 1 }) as T;
    if (name === 'claim_quote_refresh') return false as T;
    if (name === 'claim_price_backfill') return [eth.id] as T;
    if (name === 'store_price_history') completed.push(...params.p_completed as string[]);
    return {} as T;
  };
  await runRefresh(ownerId, 'manual', {}, rpc, { password: 'synthetic instance' }, async url => {
    const path = new URL(String(url)).pathname;
    calls.push(path);
    return Response.json({ coins: path.startsWith('/prices/current/') ?
      { 'coingecko:ethereum': { price: 3000, confidence: 1, timestamp: Math.floor(Date.now() / 1000) } } : {} });
  });
  return { calls, completed };
}

it('manual Refresh prices fetches the missing quote even on a queued wallet turn', async () => {
  const path = '/prices/current/coingecko:ethereum';
  expect((await refresh(0)).calls).toContain(path);
  expect((await refresh(1)).calls).toContain(path);
});

it('an empty provider chart does not complete a backfill', async () => {
  const { calls, completed } = await refresh(0);
  expect(calls.some(path => path.startsWith('/chart/'))).toBe(true);
  expect(completed).toEqual([]);
});

it('MCP reports availability after the lock expires', async () => {
  const data = state([base], [position({ locked: true, unlockAt: '2026-12-01T00:00:00Z' })]);
  const tools = portfolioTools({ portfolio: async () => ({state: data, version: 1}), call: async () => { throw Error(); } }, 'read', () => now);
  expect(evaluatePortfolio(data, now).items[0].availability).toBe('available');
  expect(await tools.find(t => t.name === 'get_portfolio')!.run({})).toMatchObject({ positions: [{ locked: false }] });
});

it.each(['standard', 'defi'] as const)('a %s token cannot inherit prices from an unrelated contract or currency', kind => {
  const contract = (c: string) => '0x' + c.repeat(40);
  const token = (c: string, qty: string, value: string) => {
    const p = position({ name: 'ABC', assetType: 'crypto', quantity: qty, kind, protocol: kind === 'defi' ? 'Pool' : null, valuationMode: 'manual_total', manualTotalValue: value,
      chainId: '1', privateInstrument: newInstrument({ id: id(), assetType: 'crypto', name: 'ABC', symbol: 'ABC', chainId: '1', contractAddress: contract(c) }) });
    const data = state([base], [p]);
    const snapshot = createSnapshot(data, { id: id(), ownerId, reason: 'daily', timestamp: now, idempotencyKey: id() });
    data.snapshots.push(snapshot);
    const roundTrip = validateImport(JSON.parse(exportPortfolioJson(data, ownerId, now)));
    expect(roundTrip.issues).toEqual([]);
    return roundTrip.data!.snapshots[0].items[0];
  };
  const past = token('1','100','100'), current = token('2','1','200');
  if (kind === 'defi') {
    expect(current.instrumentKey).toContain(contract('2'));
    const { defi: _flag, ...legacy } = current;
    expect(compositionKey([current])).toBe(compositionKey([{ ...legacy, instrumentKey: null }]));
  }
  const trend = positionTrends([{ timestamp: '2026-12-05T12:00:00Z', items: [past] }], [current], 7, Date.parse(now));
  expect(trend.get(current.positionId!)?.change).toBeNull();
  const previous = { ...current, currency: 'EUR', fxRate: '1.1', valueUsd: '220' };
  expect(positionTrends([{ timestamp: '2026-12-05T12:00:00Z', items: [previous] }], [current], 7, Date.parse(now)).get(current.positionId!)?.change).toBeNull();
});

it('changing the currency of a position starts a new price series', () => {
  const p = position();
  const current = evaluatePortfolio(state([base], [p]), now).items[0];
  const old = { ...current, currency: 'EUR', fxRate: '1.1', valueUsd: '110' };
  const trend = positionTrends([{ timestamp: '2026-12-05T12:00:00Z', items: [old] }], [current], 7, Date.parse(now));
  expect(trend.get(p.id)?.change).toBeNull();
});

it('stops an MCP deletion if another device adds a holding to that account', async () => {
  let live = { state: state([base]), version: 1 };
  const tools = portfolioTools({
    portfolio: async () => structuredClone(live),
    call: async input => {
      if (live.version === 1) {
        const added = applyMutation(live.state, 'save_position', { position: position() }, ownerId, now);
        live = { state: added.state, version: 2 };
      }
      if (input.expectedVersion !== live.version) throw new RequestError('VERSION_CONFLICT', 'Changed', 409);
      const next = applyMutation(live.state, 'delete_account', input, ownerId, now);
      live = { state: next.state, version: live.version + 1 };
      return live;
    }
  }, 'write', () => now);
  const deletion = tools.find(t => t.name === 'delete_account')!.run({ id: base.id, expectedVersion: 1 });
  await expect(deletion).rejects.toMatchObject({ code: 'VERSION_CONFLICT' });
  expect(live.state.positions).toHaveLength(1);
});
