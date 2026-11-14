import type { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openTestDatabase } from './harness.ts';

const A = '00000000-0000-4000-8000-000000000001';
const B = '00000000-0000-4000-8000-000000000002';
const INACTIVE = '00000000-0000-4000-8000-000000000003';
const DAY = 86_400_000;
let db: PGlite;
let sequence = 0;

const item = (key: string, extra: Record<string, unknown> = {}) => ({
  key, kind: 'position', positionId: `position-${key}`, accountId: 'account', accountName: 'Wallet', accountKind: 'evm', name: 'ETH', assetType: 'crypto',
  category: 'crypto', direction: 'asset', currency: 'USD', instrumentKey: 'defillama:1:native', instrumentId: 'defillama:1:native', chainId: '1', protocol: null,
  valueUsd: '2000', quantity: '1', unitPrice: '2000', quoteUnitFactor: '1', fxRate: '1', includedInTotal: true, includedInAllocation: true,
  observedAt: null, priceObservedAt: null, priceKind: 'delayed', precision: 'exact', roundingErrorUsd: '0', ...extra
});

async function snapshot(owner: string, daysAgo: number, detailed: boolean, items: ReturnType<typeof item>[] = []) {
  const id = `00000000-0000-4000-9000-${String(++sequence).padStart(12, '0')}`;
  const timestamp = new Date(Date.now() - daysAgo * DAY).toISOString();
  const data = { id, ownerId: owner, timestamp, valueUsd: '2000', quality: 'complete', reason: detailed ? 'daily' : 'refresh', detailed, summaries: { accounts: [], categories: [] } };
  await db.query('insert into snapshots(id,owner_id,timestamp,idempotency_key,data) values($1::uuid,$2,$3,$1::text,$4)', [id, owner, timestamp, JSON.stringify(data)]);
  for (const entry of items) await db.query('insert into snapshot_items(owner_id,snapshot_id,item_key,data) values($1,$2,$3,$4)', [owner, id, entry.key, JSON.stringify(entry)]);
  return timestamp;
}

const history = async (owner: string, daysBack: number) =>
  (await db.query<{ value: { timestamp: string; items: Record<string, unknown>[] }[] }>('select get_position_history($1,$2) value', [owner, new Date(Date.now() - daysBack * DAY).toISOString()])).rows[0].value;

describe('change-column position history', () => {
  let recent: string;
  let older: string;
  beforeAll(async () => {
    db = await openTestDatabase([A, B, INACTIVE]);
    await db.query('insert into profiles(id,activated) values($1,true),($2,true)', [A, B]);
    await snapshot(A, 40, true, [item('old')]);
    older = await snapshot(A, 20, true, [item('eth'), item('cash', { positionId: null, kind: 'account_total', assetType: 'cash', name: 'US dollar', instrumentKey: null, chainId: null, unitPrice: null, fxRate: null })]);
    await snapshot(A, 10, false);
    recent = await snapshot(A, 1, true, [item('eth', { valueUsd: '2100', unitPrice: '2100' })]);
    await snapshot(B, 1, true, [item('foreign')]);
  }, 20_000);
  afterAll(async () => { await db?.close(); });

  it('returns only the owner’s detailed snapshots in the range, oldest first, with the pricing fields of each item', async () => {
    const rows = await history(A, 32);
    expect(rows.map(row => row.timestamp)).toEqual([older, recent]);
    // Items come in key order; null fields are left out.
    expect(rows[0].items).toEqual([
      { name: 'US dollar', assetType: 'cash', currency: 'USD', valueUsd: '2000', quantity: '1', quoteUnitFactor: '1' },
      { positionId: 'position-eth', name: 'ETH', assetType: 'crypto', currency: 'USD', instrumentKey: 'defillama:1:native', chainId: '1', valueUsd: '2000', quantity: '1', unitPrice: '2000', quoteUnitFactor: '1', fxRate: '1' }
    ]);
    expect(rows[1].items).toEqual([expect.objectContaining({ positionId: 'position-eth', valueUsd: '2100', unitPrice: '2100' })]);
    expect(Object.keys(rows[1].items[0])).not.toContain('accountName');
    expect((await history(A, 9)).map(row => row.timestamp)).toEqual([recent]);
    expect(await history(A, 0)).toEqual([]);
  });

  it('denies an inactive portfolio, a missing start and direct calls from signed-in users', async () => {
    await expect(history(INACTIVE, 32)).rejects.toThrow(/PROFILE_INACTIVE/);
    await expect(db.query('select get_position_history($1,null)', [A])).rejects.toThrow(/INVALID_RANGE/);
    await db.exec(`reset role; set request.jwt.claim.sub = '${A}'; set request.jwt.claim.role = 'authenticated'; set role authenticated;`);
    try { await expect(history(A, 32)).rejects.toThrow(/permission denied/); }
    finally { await db.exec("reset role; set request.jwt.claim.sub = ''; set request.jwt.claim.role = 'service_role';"); }
  });
});
