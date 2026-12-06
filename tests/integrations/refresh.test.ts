import { describe, expect, it } from 'vitest';
import type { Account, PortfolioData } from '../../src/lib/domain/types.ts';
import { runRefresh } from '../../src/lib/server/refresh.ts';
import type { ServerConfig } from '../../src/lib/server/types.ts';
import type { Database } from '../../src/lib/server/database.ts';
import { PASSWORD } from './support.ts';
import { cloudflareRenderer } from '../../src/lib/server/renderer.ts';

const owner = '11111111-1111-4111-8111-111111111111';
const state = (): PortfolioData & { version: number } => ({ accounts: [], positions: [], instruments: [], quotes: [], observations: [], snapshots: [], settings: { timezone: 'UTC', observationStartedAt: null }, version: 1 });
const config: ServerConfig = { password: PASSWORD };

describe('one persisted refresh coordinator', () => {
  it('returns an existing lease without making an external request', async () => {
    let calls = 0;
    const rpc = (async () => ({ status: 'running', runId: 'existing' })) as Database;
    const result = await runRefresh(owner, 'manual', {}, rpc, config, async () => { calls++; throw new Error(); });
    expect(result.status).toBe('running');
    expect(calls).toBe(0);
  });

  it('records a carry-only daily snapshot without confirming old manual values', async () => {
    const saved = state();
    const calls: { name: string; params: Record<string, unknown> }[] = [];
    const rpc: Database = async <T>(name: string, params: Record<string, unknown> = {}) => {
      calls.push({ name, params });
      if (name === 'get_portfolio') return saved as T;
      if (name === 'acquire_refresh') return { status: 'acquired', runId: 'run', leaseToken: 'lease', version: 1, cursor: 0 } as T;
      if (name === 'claim_quote_refresh') return false as T;
      return {} as T;
    };
    const result = await runRefresh(owner, 'cron', { dailyDue: true }, rpc, config, async () => { throw new Error('unexpected provider call'); });
    expect(result.status).toBe('complete');
    expect(calls.filter((entry) => entry.name === 'get_portfolio').map((entry) => entry.params)).toEqual([
      { p_owner_id: owner, p_history_from: 'infinity', p_history_to: '-infinity' },
      { p_owner_id: owner }
    ]);
    const snapshot = calls.find((entry) => entry.name === 'commit_portfolio')?.params.p_snapshot;
    expect(snapshot).toMatchObject({ reason: 'daily', carryOnly: true });
    expect(saved.observations).toHaveLength(0);
  });

  it('keeps the last quotes when the source fails and records a safe error', async () => {
    const saved = state();
    saved.positions.push({ id: crypto.randomUUID(), ownerId: owner, accountId: crypto.randomUUID(), instrumentId: null, name: 'EUR', assetType: 'cash', kind: 'standard', direction: 'asset', quantity: '100', valuationMode: 'fx', currency: 'EUR', manualUnitPrice: null, manualTotalValue: null, chainId: null, protocol: null, pool: null, observedAt: '2026-10-01T00:00:00Z', priceObservedAt: null, observationId: null, source: 'manual', stale: false, note: '', unlockAt: null, withdrawalRestriction: '', closed: false, version: 1 });
    const writes: { name: string; params: Record<string, unknown> }[] = [];
    const rpc: Database = async <T>(name: string, params: Record<string, unknown> = {}) => {
      if (name === 'get_portfolio') return saved as T;
      if (name === 'acquire_refresh') return { status: 'acquired', runId: 'run', leaseToken: 'lease', version: 1, cursor: 0 } as T;
      if (name === 'claim_quote_refresh') return true as T;
      writes.push({ name, params });
      return {} as T;
    };
    const result = await runRefresh(owner, 'manual', {}, rpc, config, async () => new Response('private provider response', { status: 403 }));
    expect(result.status).toBe('partial');
    expect(writes.some((entry) => entry.name === 'store_quotes')).toBe(false);
    expect(JSON.stringify(result)).not.toContain('private provider response');
  });

  it.each(['2 mins ago', '1 hr ago', ''])('imports only fresh DeBank data and preserves prior values otherwise (%s)', async (age) => {
    const saved = state();
    const address = `0x${'1'.repeat(40)}`;
    const account: Account = { id: crypto.randomUUID(), ownerId: owner, name: 'Wallet', kind: 'evm', address, valuationMode: 'account_total', source: 'debank', totalValueUsd: '90', totalObservedAt: '2026-10-01T00:00:00Z', observationId: null, detailComplete: false, stale: true, archived: false, version: 1 };
    saved.accounts.push(account, { ...account, id: crypto.randomUUID(), address: `0x${'2'.repeat(40)}` });
    const writes: { name: string; params: Record<string, unknown> }[] = [];
    const rpc: Database = async <T>(name: string, params: Record<string, unknown> = {}) => {
      if (name === 'get_portfolio') return structuredClone(saved) as T;
      if (name === 'acquire_refresh') return { status: 'acquired', runId: 'run', leaseToken: 'lease', version: 1, cursor: 0 } as T;
      if (name === 'reserve_browser_attempt') return { status: 'acquired', attemptId: 'attempt' } as T;
      writes.push({ name, params });
      return {} as T;
    };
    let browserCalls = 0;
    // Reduced captured layout with synthetic balances verifies the full coordinator path.
    const html = `<main><div class="HeaderInfo_address__test">${address}</div><div class="HeaderInfo_totalAssetInner__test">$100.00</div><div class="ChainPopover_chainLable__test ChainPopover_isSelected__test"><div class="ChainPopover_chainLableText__test">All Chain</div></div><p>Data updated ${age}</p><div class="TokenWallet_container__test"><div class="ProjectTitle_projectTitle__test"><div class="ProjectTitle_name__test">Wallet</div></div><div class="db-table-header">${['Token', 'Price', 'Amount', 'USD Value'].map((text) => `<div class="db-table-headerItem">${text}</div>`).join('')}</div><div class="db-table-row"><div class="db-table-cell"><a href="/token/eth/0x${'3'.repeat(40)}"><img src="https://static.debank.com/image/token/logo/usdc.png" />USDC</a></div><div class="db-table-cell">$1.00</div><div class="db-table-cell">80</div><div class="db-table-cell">$80.00</div></div></div><div id="eth_aave3" class="ProjectTitle_projectTitle__test"><img src="https://static.debank.com/image/project/logo/aave.png" /><div class="ProjectTitle_name__test">Aave V3</div><div class="projectTitle-number">$20.00</div></div></main>`;
    // DefiLlama does not price the synthetic token, so both rows keep DeBank's values.
    const result = await runRefresh(owner, 'manual', { accountId: account.id }, rpc, { ...config, renderer: cloudflareRenderer({ accountId: 'a'.repeat(32), apiToken: 'server-only' }) }, async (input) => {
      if (String(input).startsWith('https://coins.llama.fi/')) return Response.json({ coins: {} });
      if (String(input).includes('blockscout.com') || String(input).includes('explorer.optimism.io')) return Response.json({items:[],next_page_params:null});
      if (!String(input).includes('cloudflare.com')) return Response.json({}, {status:503});
      browserCalls++;
      return Response.json({ success: true, result: html }, { headers: { 'x-browser-ms-used': '1000' } });
    });
    expect(browserCalls).toBe(1);
    const commit = writes.find((write) => write.name === 'commit_portfolio');
    if (age !== '2 mins ago') {
      expect(commit).toBeUndefined();
      expect(result).toMatchObject({ status: 'partial', errors: [{ source: 'debank', accountId: account.id, code: age ? 'source_stale' : 'source_age_unknown' }] });
      expect(writes.find((write) => write.name === 'finish_browser_attempt')?.params).toMatchObject({ p_measured_seconds: 1, p_outcome: 'error' });
      return;
    }
    expect(commit).toBeDefined();
    expect(commit!.params.p_snapshot).toMatchObject({ valueUsd: '190' });
    const updated = commit!.params.p_state as PortfolioData;
    expect(updated.accounts.find((row) => row.id === account.id)).toMatchObject({ totalValueUsd: '100', detailComplete: false, valuationMode: 'detailed' });
    expect(updated.accounts.find((row) => row.id === account.id)?.totalObservedAt).toBeNull();
    expect(updated.positions).toHaveLength(2);
    expect(updated.positions.find((position) => position.protocol === 'Aave V3')).toMatchObject({ kind: 'defi', iconUrl: null, protocolIconUrl: 'https://static.debank.com/image/project/logo/aave.png' });
    expect(updated.positions.find((position) => position.name === 'USDC')?.privateInstrument?.iconUrl).toBe('https://static.debank.com/image/token/logo/usdc.png');
    expect(updated.observations[0].sourceAge).toBe('2 mins ago');
    expect(updated.observations[0].fetchedAt).not.toBe('2026-10-01T00:00:00Z');
  });

  it.each([['$100.00', true], ['$500.00', false]] as const)('closes positions missing from a sync and keeps an unexplained total as the wallet remainder (%s)', async (total, explained) => {
    const saved = state();
    const address = `0x${'1'.repeat(40)}`;
    const account: Account = { id: crypto.randomUUID(), ownerId: owner, name: 'Wallet', kind: 'evm', address, valuationMode: 'account_total', source: 'debank', totalValueUsd: '90', totalObservedAt: null, observationId: null, detailComplete: false, stale: false, archived: false, version: 1 };
    saved.accounts.push(account);
    const withdrawn = { id: crypto.randomUUID(), ownerId: owner, accountId: account.id, instrumentId: null, name: 'WBTC', assetType: 'crypto', kind: 'defi', direction: 'asset', quantity: '1', valuationMode: 'manual_total', currency: 'USD', manualUnitPrice: null, manualTotalValue: '60', chainId: '1', protocol: 'Yield Basis', pool: null, observedAt: '2026-10-01T00:00:00Z', priceObservedAt: null, observationId: null, source: 'debank', stale: false, note: '', unlockAt: null, withdrawalRestriction: '', closed: false, version: 1 } satisfies PortfolioData['positions'][number];
    saved.positions.push(withdrawn);
    const writes: { name: string; params: Record<string, unknown> }[] = [];
    const rpc: Database = async <T>(name: string, params: Record<string, unknown> = {}) => {
      if (name === 'get_portfolio') return structuredClone(saved) as T;
      if (name === 'acquire_refresh') return { status: 'acquired', runId: 'run', leaseToken: 'lease', version: 1, cursor: 0 } as T;
      if (name === 'reserve_browser_attempt') return { status: 'acquired', attemptId: 'attempt' } as T;
      writes.push({ name, params });
      return {} as T;
    };
    const html = `<main><div class="HeaderInfo_address__test">${address}</div><div class="HeaderInfo_totalAssetInner__test">${total}</div><div class="ChainPopover_chainLable__test ChainPopover_isSelected__test"><div class="ChainPopover_chainLableText__test">All Chain</div></div><p>Data updated 1 min ago</p><div class="TokenWallet_container__test"><div class="db-table-header">${['Token', 'Price', 'Amount', 'USD Value'].map((text) => `<div class="db-table-headerItem">${text}</div>`).join('')}</div><div class="db-table-row"><div class="db-table-cell"><a href="/token/eth/0x${'3'.repeat(40)}">USDC</a></div><div class="db-table-cell">$1.00</div><div class="db-table-cell">100</div><div class="db-table-cell">$100.00</div></div></div></main>`;
    const result = await runRefresh(owner, 'manual', { accountId: account.id }, rpc, { ...config, renderer: cloudflareRenderer({ accountId: 'a'.repeat(32), apiToken: 'server-only' }) }, async (input) => String(input).startsWith('https://coins.llama.fi/')
      ? Response.json({ coins: {} }) : Response.json({ success: true, result: html }, { headers: { 'x-browser-ms-used': '1000' } }));
    const commit = writes.find((write) => write.name === 'commit_portfolio')!.params;
    const updated = commit.p_state as PortfolioData;
    // A position missing from the page is gone either way; DeBank's unexplained rest stays as the wallet remainder.
    expect(updated.positions.find((position) => position.id === withdrawn.id)).toMatchObject({ stale: true, closed: true, version: 2 });
    expect(commit.p_snapshot).toMatchObject({ valueUsd: explained ? '100' : '500' });
    // A breakdown that explains the total is a successful sync, not an incomplete one.
    expect(result).toMatchObject(explained ? { status: 'complete', errors: [] } : { status: 'partial', errors: [{ source: 'debank', accountId: account.id, code: 'details_incomplete' }] });
  });

  it('uses stable Cloudflare slots for scheduled and requested syncs without changing saved preferences', async () => {
    const saved = state();
    const accounts: Account[] = Array.from({ length: 12 }, (_, index) => ({
      id: `00000000-0000-4000-8000-${String(index + 1).padStart(12, '0')}`, ownerId: owner, name: `Wallet ${index + 1}`, kind: 'evm',
      address: `0x${String(index + 1).padStart(40, '0')}`, valuationMode: 'account_total', source: 'debank', totalValueUsd: null,
      totalObservedAt: null, observationId: null, detailComplete: false, stale: true, archived: false, version: 1
    }));
    saved.accounts = [...accounts].reverse();
    const reserved: unknown[] = [];
    const rpc: Database = async <T>(name: string, params: Record<string, unknown> = {}) => {
      if (name === 'get_portfolio') return structuredClone(saved) as T;
      if (name === 'acquire_refresh') return { status: 'acquired', runId: 'run', leaseToken: 'lease', version: 1, cursor: 20 } as T;
      if (name === 'claim_quote_refresh') return false as T;
      if (name === 'reserve_browser_attempt') {
        reserved.push(params.p_account_id);
        return { status: 'deferred', reason: 'frequency' } as T;
      }
      if (name === 'commit_portfolio') throw new Error('Wallet preferences must be preserved.');
      return {} as T;
    };
    const run = (trigger: 'cron' | 'manual', accountId?: string) => runRefresh(owner, trigger, { accountId }, rpc,
      { ...config, renderer: cloudflareRenderer({ accountId: 'a'.repeat(32), apiToken: 'server-only' }) },
      async () => { throw new Error('No browser attempt allowed'); });
    await run('cron');
    expect(reserved).toEqual([accounts[0].id]);
    expect(await run('manual', accounts[10].id)).toMatchObject({
      status: 'deferred', errors: [{ accountId: accounts[10].id, code: 'wallet_limit', message: expect.stringContaining('Manual') }]
    });
    expect(reserved).toHaveLength(1);

    accounts[0].source = 'manual';
    await run('manual', accounts[10].id);
    expect(reserved).toEqual([accounts[0].id, accounts[10].id]);
  });

  it('advances past a wallet at its frequency limit so the next wallet is not starved', async () => {
    const saved = state();
    saved.accounts = [1, 2].map((index) => ({ id: `${index}1111111-1111-4111-8111-111111111111`, ownerId: owner, name: `Wallet ${index}`, kind: 'evm', address: `0x${String(index).repeat(40)}`, valuationMode: 'account_total', source: 'debank', totalValueUsd: null, totalObservedAt: null, observationId: null, detailComplete: false, stale: true, archived: false, version: 1 }));
    let nextCursor = -1;
    const retryAfter = '2026-10-10T00:46:32.000Z';
    let persistedErrors: unknown;
    const rpc: Database = async <T>(name: string, params: Record<string, unknown> = {}) => {
      if (name === 'get_portfolio') return structuredClone(saved) as T;
      if (name === 'acquire_refresh') return { status: 'acquired', runId: 'run', leaseToken: 'lease', version: 1, cursor: 0 } as T;
      if (name === 'claim_quote_refresh') return false as T;
      if (name === 'reserve_browser_attempt') return { status: 'deferred', reason: 'frequency', nextAvailableAt: retryAfter } as T;
      if (name === 'finish_refresh') { nextCursor = params.p_cursor as number; persistedErrors = params.p_errors; }
      return {} as T;
    };
    const result = await runRefresh(owner, 'cron', {}, rpc, { ...config, renderer: cloudflareRenderer({ accountId: 'a'.repeat(32), apiToken: 'server-only' }) }, async () => { throw new Error('No browser attempt allowed'); });
    expect(result.status).toBe('deferred');
    expect(nextCursor).toBe(2);
    expect(result.nextAvailableAt).toBe(retryAfter);
    expect(persistedErrors).toEqual([{ source: 'debank', accountId: saved.accounts[0].id, code: 'frequency', retryAfter, message: expect.stringContaining('schedule') }]);
  });
});
