import { describe, expect, it } from 'vitest';
import type { Account } from '../../src/lib/domain/types.ts';
import type { Database } from '../../src/lib/server/database.ts';
import { refreshDeBankWallet } from '../../src/lib/server/debank.ts';
import { fetchEtherFiCashDebt } from '../../src/lib/server/etherfi.ts';
import { exportPortfolioJson, validateImport } from '../../src/lib/domain/transfer.ts';
import { evaluatePortfolio } from '../../src/lib/domain/valuation.ts';
import type { StoredPortfolio, SyncContext } from '../../src/lib/server/types.ts';

const vault = `0x${'1'.repeat(40)}`;
const config = { rpcUrl: 'https://optimism.example', vaults: new Set([vault]) };
const word = (amount: bigint | number) => amount.toString(16).padStart(64, '0');

/** Encode the dynamic SafeCashData tuple, with one borrowed token when nonzero. */
function cashData(debt: bigint) {
  const collateral = [0];
  const borrows = debt ? [1, 123, debt] : [0];
  const prices = [0];
  const withdrawal = [96, 128, 0, 0, 0];
  const debitSpend = [128, 160, 192, 0, 0, 0, 0];
  const at = (words: number) => words * 32;
  const head = 13;
  const afterCollateral = head + collateral.length;
  const afterBorrows = afterCollateral + borrows.length;
  const afterPrices = afterBorrows + prices.length;
  const afterWithdrawal = afterPrices + withdrawal.length;
  return '0x' + [
    32, 0, at(head), at(afterCollateral), at(afterBorrows), at(afterPrices), 100_000_000n, debt,
    0, 0, 0, 0, 0, at(afterWithdrawal), ...collateral, ...borrows, ...prices, ...withdrawal, ...debitSpend
  ].map(word).join('');
}

type Options = { chain?: string; registered?: boolean; corrupt?: boolean; unavailable?: boolean };
function optimism(debt: bigint, options: Options = {}): typeof fetch {
  return async (_url, init) => {
    if (options.unavailable) return new Response(null, { status: 503 });
    const { id, method, params } = JSON.parse(String(init?.body));
    let result: string;
    if (method === 'eth_chainId') result = options.chain ?? '0xa';
    else if (method === 'eth_blockNumber') result = '0xabcdef';
    else {
      expect(method).toBe('eth_call');
      const [call, block] = params;
      expect(block).toBe('0xabcdef');
      if (call.to.toLowerCase() === '0xf4e147db314947fc1275a8cbb6cde48c510cd8cf') {
        expect(call.data).toHaveLength(74);
        result = '0x' + word(options.registered === false ? 0 : 1);
      } else {
        expect(call.to.toLowerCase()).toBe('0x7da874f3baca1a8f0af27e5cee1b8c66a772f84e');
        expect(call.data.endsWith(vault.slice(2).padStart(64, '0') + word(64) + word(0))).toBe(true);
        result = options.corrupt ? '0x' + word(0) : cashData(debt);
      }
    }
    return Response.json({ jsonrpc: '2.0', id, result });
  };
}

describe('ether.fi Cash debt', () => {
  it('decodes six-decimal USD without converting through a floating-point number', async () => {
    expect(await fetchEtherFiCashDebt(config, vault, optimism(123_456_789n), 8000)).toBe('123.456789');
  });

  it.each([
    [{ chain: '0x1' }, 'etherfi_wrong_chain'],
    [{ registered: false }, 'etherfi_not_a_safe'],
    [{ corrupt: true }, 'etherfi_invalid_response']
  ])('rejects an unsupported RPC reply (%j)', async (options, code) => {
    await expect(fetchEtherFiCashDebt(config, vault, optimism(1n, options), 8000)).rejects.toMatchObject({ code });
  });

  it('reconciles a signed liability with DeBank, preserves it on errors, and closes it at a confirmed zero', async () => {
    const account: Account = {
      id: crypto.randomUUID(), ownerId: crypto.randomUUID(), address: vault, name: 'Cash vault', kind: 'evm', source: 'debank',
      valuationMode: 'detailed', totalValueUsd: null, totalObservedAt: null, observationId: null, detailComplete: false,
      stale: false, archived: false, version: 1
    };
    const state: StoredPortfolio = { accounts: [account], positions: [], instruments: [], quotes: [], observations: [], snapshots: [], version: 1,
      settings: { timezone: 'UTC', observationStartedAt: null } };
    let walletTotal = '100';
    const errors: SyncContext['errors'] = [];
    const rpc = (async () => ({ status: 'acquired', attemptId: 'attempt' })) as Database;
    const render = async () => ({ html: `<main><div class="HeaderInfo_address__test">${vault}</div><div class="HeaderInfo_totalAssetInner__test">$${walletTotal}.00</div><div class="ChainPopover_chainLable__test ChainPopover_isSelected__test"><div class="ChainPopover_chainLableText__test">All Chain</div></div><p>Data updated 1 min ago</p><div class="TokenWallet_container__test"><div class="ProjectTitle_projectTitle__test"><div class="ProjectTitle_name__test">Wallet</div></div><div class="db-table-header">${['Token', 'Price', 'Amount', 'USD Value'].map(text => `<div class="db-table-headerItem">${text}</div>`).join('')}</div><div class="db-table-row"><div class="db-table-cell"><a href="/token/op/0x${'2'.repeat(40)}">TEST</a></div><div class="db-table-cell">$1.00</div><div class="db-table-cell">100</div><div class="db-table-cell">$100.00</div></div></div></main>`, finalUrl: null, browserMs: 1000 });
    async function sync(debt: bigint, options?: Options) {
      const rpcFetch = optimism(debt, options);
      return refreshDeBankWallet(structuredClone(account), {
        state, rpc, errors, config: { password: '', etherFiCash: config, renderer: { name: 'chrome', dailyLimitSeconds: null, walletLimit: null, render } },
        transport: (input, init) => String(input) === config.rpcUrl ? rpcFetch(input, init) : Promise.resolve(Response.json({ coins: {} })),
        lease: { runId: 'run', leaseToken: 'lease' }, outsideSyncLimit: new Set(), deadline: Date.now() + 15_000,
        requested: true, manual: true
      });
    }
    expect((await sync(12_500_000n)).observation).toBeDefined();
    expect(evaluatePortfolio(state)).toMatchObject({ valueUsd: '87.5', liabilitiesUsd: '12.5' });
    const loan = state.positions.find(position => position.direction === 'liability')!;
    expect(loan).toMatchObject({ protocol: 'ether.fi Cash', manualTotalValue: '12.5', source: 'debank', valueSource: 'etherfi_cashlens', closed: false });
    const restored = validateImport(JSON.parse(exportPortfolioJson(state, loan.ownerId)));
    expect(restored.issues).toEqual([]);
    expect(restored.data?.positions.find(position => position.id === loan.id)?.valueSource).toBe('etherfi_cashlens');

    const previous = structuredClone(state);
    expect((await sync(0n, { unavailable: true })).observation).toBeUndefined();
    expect(state).toEqual(previous);
    expect(errors.at(-1)).toMatchObject({ code: 'etherfi_unavailable', accountId: account.id });

    walletTotal = '86';
    expect((await sync(12_500_000n)).observation).toBeUndefined();
    expect(state).toEqual(previous);
    expect(errors.at(-1)).toMatchObject({ code: 'etherfi_overlap' });

    walletTotal = '100';
    expect((await sync(0n)).observation).toBeDefined();
    expect(state.positions.find(position => position.id === loan.id)?.closed).toBe(true);
    expect(evaluatePortfolio(state)).toMatchObject({ valueUsd: '100', liabilitiesUsd: '0' });
  });
});
