import { expect, it } from 'vitest';
import { createDatabase } from '../../src/lib/server/database.ts';
import { openTestDatabase } from './harness.ts';
import { backfillActions, mergeSeries, report } from '../../src/lib/server/backfill.ts';
import { atTime, reconstruct, validSeries, type BalanceSeries } from '../../src/lib/domain/backfill.ts';
import { scanBalances, trimEvents } from '../../src/lib/server/wallet-scan.ts';
import { exportPortfolioJson, remapImport, validateImport } from '../../src/lib/domain/transfer.ts';
import { createSnapshot } from '../../src/lib/domain/history.ts';
import type { Account, PortfolioData } from '../../src/lib/domain/types.ts';

const owner = crypto.randomUUID(),
  id = crypto.randomUUID(),
  other = crypto.randomUUID();
const account: Account = {
  id,
  ownerId: owner,
  kind: 'evm',
  source: 'debank',
  address: '0x' + '1'.repeat(40),
  name: 'Example',
  archived: false,
  totalValueUsd: null,
  totalObservedAt: null,
  observationId: null,
  detailComplete: false,
  stale: true,
  version: 1,
  valuationMode: 'detailed'
};
const series: BalanceSeries = {
  accountId: id,
  chain: '1',
  token: 'native',
  source: 'Blockscout',
  symbol: 'ETH',
  until: 300,
  events: [
    [100, '2'],
    [150, '1'],
    [250, '0']
  ],
  prices: [
    [100, '3'],
    [150, '4']
  ]
};
const portfolio: PortfolioData = {
  settings: { timezone: 'UTC', observationStartedAt: null },
  accounts: [account],
  instruments: [],
  positions: [],
  observations: [],
  quotes: [],
  snapshots: []
};

it('keeps transaction times, sold tokens and an internal transfer without double counting', () => {
  const second: BalanceSeries = {
    ...series,
    accountId: other,
    events: [
      [150, '1'],
      [250, '2']
    ]
  };
  const rows = reconstruct([], [series, second], new Map(), 0, 299, 500);
  expect(rows.map((p) => p.valueUsd)).toEqual(['6', '8', '8', '8']);
  expect(rows.every((p) => p.quality === 'partial')).toBe(true);
  expect(atTime(series, 300)).toBeUndefined();
  expect(atTime({ ...series, prices: [] }, 160)?.value).toBeNull();
  expect(atTime({ ...series, prices: [] }, 250)?.value).toBe('0');
  expect(atTime({ ...series, sampled: true, until: 200000 }, 100000)).toBeUndefined();
  expect(trimEvents(series.events, 130, 220)).toEqual([
    [130, '2'],
    [150, '1']
  ]);
  expect(validSeries({ ...series, events: [[3, '-1']] })).toBe(false);
  expect(mergeSeries([series], [{ ...series, prices: [] }])).toEqual([series]);
  expect(mergeSeries([series], [{ ...series, events: series.events.slice(1), prices: [] }])).toEqual([series]);
});

it('keeps the original snapshot, avoids observed balances and never uses a later quote', () => {
  const snap = createSnapshot(
    { ...portfolio, accounts: [] },
    {
      id: crypto.randomUUID(),
      ownerId: owner,
      timestamp: new Date(155000).toISOString(),
      reason: 'daily',
      idempotencyKey: 'test'
    }
  );
  const [projected] = reconstruct([snap], [series], new Map(), 0, 299, 0);
  expect(projected.valueUsd).toBe('4');
  expect(snap.valueUsd).toBe('0');
  snap.summaries!.accounts.push({ key: id, label: 'Wallet', valueUsd: '4', missingCount: 0, sharePercent: null });
  expect(reconstruct([snap], [series], new Map(), 0, 299, 0)[0]).toBe(snap);
  expect(atTime({ ...series, prices: [[160, '5']] }, 155)?.value).toBeNull();
});

it('checks a previously sold ERC-20 at canonical transfer blocks and rejects untrusted transfers', async () => {
  const token = '0x' + '2'.repeat(40);
  const hash = (n: number) => '0x' + String(n).repeat(64);
  const transport: typeof fetch = async (url, init) => {
    if (String(url).includes('coin-balance')) return Response.json({ items: [], next_page_params: null });
    if (String(url).includes('token-transfers'))
      return Response.json({
        items: [2, 1].map((n) => ({
          block_hash: hash(n),
          block_number: n,
          timestamp: new Date(n * 100000).toISOString(),
          token: { address_hash: token, type: 'ERC-20', symbol: 'T', exchange_rate: '1' },
          from: { hash: account.address },
          to: { hash: token },
          total: { value: '7' }
        })),
        next_page_params: null
      });
    const body = JSON.parse(String(init?.body));
    if (body.method === 'eth_chainId') return Response.json({ jsonrpc: '2.0', id: 1, result: '0x1' });
    expect(body[0].params[1].requireCanonical).toBe(true);
    const first = body[0].params[1].blockHash === hash(1);
    return Response.json([first ? 7 : 0, 0].map((n, id) => ({ id, result: '0x' + String(n).padStart(64, '0') })));
  };
  const result = await scanBalances({ account, until: 300, tokens: [] }, '1', transport);
  expect(result.series[0].events).toEqual([
    [100, '7'],
    [200, '0']
  ]);
});

it('leases one job, previews, applies once, remaps portable history and undoes without changing snapshots', async () => {
  const db = await openTestDatabase([owner, other]);
  try {
    const rpc = createDatabase({ query: (text, values) => db.query(text, values) });
    await db.query('insert into accounts(id,owner_id,version,data) values ($1,$2,1,$3)', [id, owner, JSON.stringify(account)]);
    const action = backfillActions(rpc);
    const run = crypto.randomUUID(),
      lease = crypto.randomUUID(),
      interrupted = crypto.randomUUID();
    await rpc('wallet_backfill', { p_owner_id: owner, p_run: run, p_action: 'start', p_chains: ['1'] });
    expect(await rpc('claim_wallet_backfill', { p_lease: interrupted })).toMatchObject({ chain: '1' });
    await db.query("update wallet_backfills set expires=now()-interval '1 second'");
    expect(await rpc('claim_wallet_backfill', { p_lease: lease })).toMatchObject({ chain: '1', account: { id } });
    expect(await rpc('claim_wallet_backfill', { p_lease: crypto.randomUUID() })).toBeNull();
    expect(await rpc('finish_wallet_backfill', { p_lease: interrupted, p_series: [], p_report: {} })).toBe(false);
    await rpc('finish_wallet_backfill', {
      p_lease: lease,
      p_series: [series],
      p_report: report({ series: [series], gaps: [] })
    });
    const read = () => action(owner, { action: 'wallet_backfill_read' });
    expect(await read()).toEqual({ series: [] });
    await expect(action(other, { action: 'wallet_backfill_apply', run })).rejects.toThrow();
    await action(owner, { action: 'wallet_backfill_apply', run });
    await expect(action(owner, { action: 'wallet_backfill_apply', run })).rejects.toThrow();
    expect(await read()).toEqual({ series: [series] });
    const backup = validateImport(JSON.parse(exportPortfolioJson({ ...portfolio, walletHistory: [series] }, owner)));
    expect(backup.issues).toEqual([]);
    const copy = remapImport(backup.data!, other, () => crypto.randomUUID());
    expect(copy.walletHistory?.[0].accountId).toBe(copy.accounts[0].id);
    expect(copy.accounts[0].id).not.toBe(id);
    const cancelled = crypto.randomUUID();
    await rpc('wallet_backfill', { p_owner_id: owner, p_run: cancelled, p_action: 'start', p_chains: ['1'] });
    await action(owner, { action: 'wallet_backfill_cancel', run: cancelled });
    expect(await read()).toEqual({ series: [series] });
    await action(owner, { action: 'wallet_backfill_undo', run: cancelled });
    expect(await read()).toEqual({ series: [] });
    expect((await db.query('select * from snapshots')).rows).toHaveLength(0);
  } finally {
    await db.close();
  }
}, 30000);
