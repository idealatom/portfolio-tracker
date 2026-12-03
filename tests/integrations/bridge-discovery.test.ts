import { describe, expect, it } from 'vitest';
import { evaluatePortfolio } from '../../src/lib/domain/valuation.ts';
import type { Observation } from '../../src/lib/domain/types.ts';
import type { Database } from '../../src/lib/server/database.ts';
import { stableUuid } from '../../src/lib/server/hash.ts';
import { runRefresh } from '../../src/lib/server/refresh.ts';
import type { StoredPortfolio } from '../../src/lib/server/types.ts';
import { address, bridgeFixture, day, pad, paid, time, token, tx, withdrawal } from '../fixtures/bridge-settlement.ts';

const txL2 = '0x' + '6'.repeat(64);
const blockL2 = '0x' + '7'.repeat(64);
const finalizedHash = '0x' + '8'.repeat(64);
const l2Bridge = '0x4200000000000000000000000000000000000010';
const initiated = '0x73d170910aba9e6d50b102db522b1dbcd796216f5128b445aa2135272886497e';
const passed = '0x02a52367d10742d8032712c1bb8e0144ff1ec5ffda1ed7d70bb05a2744955054';
const page = (listed: boolean) => `<div class="HeaderInfo_address__a">${address}</div><div class="ChainPopover_chainLable__a ChainPopover_isSelected__a"><span class="ChainPopover_chainLableText__a">All Chain</span></div>
  <div class="HeaderInfo_totalAssetInner__a">$${listed ? '135' : '0'}</div><p>Data updated just now</p>${listed ? `
  <div class="TokenWallet_container__x"></div><div class="Project_project__x"><div class="ProjectTitle_projectTitle__x" id="eth_unichainbridge"><div class="ProjectTitle_name__x">Unichain Bridge</div><div class="projectTitle-number">$125</div></div>
  <div class="Panel_container__x"><div class="BookMark_bookmark__x">Locked</div><div class="table_header__test"><div></div><div>Pool</div><div>Balance</div><div>USD Value</div></div>
  <div class="table_content__test"><div class="table_contentRow__test"><div>Locked</div><div><a href="/token/eth/${token}">TOKEN</a></div><div>0.2522 <a href="/token/eth/${token}">TOKEN</a></div><div>$125</div></div></div></div></div>` : ''}`;

function scenario() {
  const f = bridgeFixture();
  const state: StoredPortfolio = { ...f.state, version: 1 };
  f.position.id = stableUuid(f.account.ownerId + ':' + f.account.id + ':protocol:eth_unichainbridge');
  const settings = { multiple: false, tipClaim: false, listed: false, confirmed: false, wrongHash: false, unavailable: false };
  const writes: Observation[][] = [];
  const rpc: Database = async <T>(name: string, params: Record<string, unknown> = {}) => {
    if (name === 'get_portfolio') return structuredClone(state) as T;
    if (name === 'acquire_refresh') return { status: 'acquired', cursor: 0, runId: 'run', leaseToken: 'lease' } as T;
    if (name === 'reserve_browser_attempt') return { status: 'acquired', attemptId: 'attempt' } as T;
    if (name === 'commit_portfolio') { Object.assign(state, params.p_state); writes.push(params.p_observations as Observation[]); }
    return false as T;
  };
  const meta = { removed: false, transactionHash: txL2, blockHash: blockL2, blockNumber: '0x10' };
  const exit = { ...meta, address: l2Bridge, topics: [initiated, '0x' + pad(token), '0x' + pad('9'.repeat(40)), '0x' + pad(address)],
    data: '0x' + pad(address) + paid + pad('60') + pad('0') };
  const transport: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    if (url.hostname === 'unichain.blockscout.com') {
      if (url.pathname === '/api/v2/blocks/32') return Response.json({ height: 32, hash: finalizedHash });
      expect(url.pathname).toBe('/api');
      expect(url.searchParams.get('topic1')).toBe('0x' + pad(token));
      expect(url.searchParams.get('topic3')).toBe('0x' + pad(address));
      return Response.json({ status: '1', result: settings.multiple ? [exit, { ...exit, transactionHash: blockL2 }] : [exit] });
    }
    if (url.hostname === 'eth.blockscout.com') {
      expect(url.searchParams.get('topic1')).toBe(withdrawal);
      return Response.json({ status: '1', result: [{ transactionHash: tx }] });
    }
    if (url.hostname.startsWith('unichain')) {
      if (settings.unavailable) return new Response(null, { status: 503 });
      const { id, method, params } = JSON.parse(String(init?.body));
      let result;
      if (method === 'eth_chainId') result = '0x82';
      else if (method === 'eth_getLogs') {
        expect(params).toEqual([{ address: l2Bridge, fromBlock: '0x21', toBlock: 'latest',
          topics: [initiated, '0x' + pad(token), null, '0x' + pad(address)] }]);
        result = settings.tipClaim ? [exit] : [];
      } else if (method === 'eth_getBlockByNumber') {
        const head = params[0] === 'finalized';
        result = { hash: head ? finalizedHash : blockL2, number: head ? '0x20' : '0x10',
          timestamp: '0x' + (head ? Math.floor(Date.now() / 1000) - 60 : time - 4 * day / 1000).toString(16) };
      } else {
        expect(params).toEqual([txL2]);
        result = { ...meta, status: '0x1', logs: [exit, { ...meta, address: '0x4200000000000000000000000000000000000016',
          topics: [passed, '0x' + pad('1'), '0x' + pad('4200000000000000000000000000000000000007'), '0x' + pad('9a3d64e386c18cb1d6d5179a9596a4b5736e98a6')],
          data: '0x' + pad('0') + pad('ff') + pad('80') + (settings.wrongHash ? blockL2 : withdrawal).slice(2) + pad('0') }] };
      }
      return Response.json({ id, jsonrpc: '2.0', result });
    }
    if (url.hostname === 'coins.llama.fi') return Response.json({ coins: {} });
    return f.transport(input, init);
  };
  const sync = (trigger: 'cron' | 'manual') => runRefresh(f.account.ownerId, trigger, { accountId: f.account.id }, rpc,
    { password: 'test', renderer: { name: 'chrome', dailyLimitSeconds: null, walletLimit: null,
      render: async () => ({ html: page(settings.listed) + (settings.confirmed ? '<p>No assets found</p>' : ''), finalUrl: null, browserMs: 1 }) } }, transport);
  return { state, settings, writes, sync };
}

describe('automatic bridge reconciliation at the normal DeBank refresh entry point', () => {
  it.each(['cron', 'manual'] as const)('discovers a unique paid claim during %s, without a hash, and retires it once', async trigger => {
    const { state, sync, writes } = scenario();
    expect((await sync(trigger)).errors).toEqual([expect.objectContaining({ code: 'bridge_payout_confirmed' })]);
    expect(writes[0]).toMatchObject([{ bridgeSettlement: { initiationTransactionHash: txL2, withdrawalHash: withdrawal, transactionHash: tx } }]);
    expect(state.accounts[0]).toMatchObject({ totalValueUsd: '10', version: 2 });
    expect(state.positions[0]).toMatchObject({ closed: true, version: 2 });
    expect(evaluatePortfolio(state).valueUsd).toBe('10');
    await sync(trigger);
    expect(writes).toHaveLength(1);
  });

  it('keeps the payout receipt when a verified page already dropped the claim, without subtracting the payment from the new total', async () => {
    const { state, settings, sync } = scenario();
    settings.confirmed = true;
    expect((await sync('manual')).status).toBe('complete');
    expect(state.accounts[0]).toMatchObject({ totalValueUsd: '0', version: 2 });
    expect(state.positions[0]).toMatchObject({ closed: true, version: 2 });
    expect(state.observations.find(row => row.id === state.positions[0].observationId)?.bridgeSettlement).toMatchObject({ initiationTransactionHash: txL2 });
    expect(evaluatePortfolio(state).valueUsd).toBe('0');
  });

  it('rechecks a freshly listed paid claim and keeps its receipt through later repeated source pages and outages', async () => {
    const { state, settings, sync } = scenario();
    settings.listed = true;
    await sync('manual');
    for (let i = 0; i < 2; i++) {
      expect(state.positions.find(row => row.name === 'TOKEN')?.closed).toBe(true);
      expect(evaluatePortfolio(state).valueUsd).toBe('10');
      expect(state.observations.filter(row => row.bridgeSettlement)).toHaveLength(1);
      await sync('manual');
    }
    settings.unavailable = true;
    const unchanged = structuredClone(state);
    expect((await sync('manual')).errors).toEqual([expect.objectContaining({ code: 'bridge_claim_unverified' })]);
    expect(state).toEqual(unchanged);
  });

  it.each(['multiple', 'tipClaim', 'wrongHash'] as const)('keeps the position under review for %s', async flag => {
    const { state, settings, sync } = scenario();
    settings[flag] = true;
    await sync('cron');
    expect(state.positions[0].closed).toBe(false);
    expect(state.observations.filter(row => row.bridgeSettlement)).toEqual([]);
    expect(evaluatePortfolio(state).valueUsd).toBe('135');
  });
});
