import { describe, expect, it } from 'vitest';
import type { Account, Instrument, PortfolioData, Position, Quote } from '../../src/lib/domain/types.ts';
import { newPosition } from '../../src/lib/domain/records.ts';
import { evaluatePortfolio } from '../../src/lib/domain/valuation.ts';
import { runRefresh } from '../../src/lib/server/refresh.ts';
import type { ServerConfig } from '../../src/lib/server/types.ts';
import type { Database } from '../../src/lib/server/database.ts';
import { cryptoInstrument, fetchCryptoHistory, fetchCryptoPrices, pricesAgree } from '../../src/lib/server/prices.ts';
import { lockedByLabel, priceWalletHoldings, storeWalletPrices } from '../../src/lib/server/wallets.ts';
import { PASSWORD } from './support.ts';
import { cloudflareRenderer } from '../../src/lib/server/renderer.ts';

const owner = '11111111-1111-4111-8111-111111111111';
const address = `0x${'1'.repeat(40)}`;
const USDC = '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48';
const UNKNOWN = `0x${'3'.repeat(40)}`;
const config: ServerConfig = { password: PASSWORD, renderer: cloudflareRenderer({ accountId: 'a'.repeat(32), apiToken: 'server-only' }) };
const seconds = () => Math.floor(Date.now() / 1000) - 60;
const llama = (coins: Record<string, unknown>) => Response.json({ coins });
const wallet = (): Account => ({ id: '21111111-1111-4111-8111-111111111111', ownerId: owner, name: 'Wallet', kind: 'evm', address, valuationMode: 'account_total', source: 'debank', totalValueUsd: null, totalObservedAt: null, observationId: null, detailComplete: false, stale: true, archived: false, version: 1 });
const empty = (): PortfolioData & { version: number } => ({ accounts: [], positions: [], instruments: [], quotes: [], observations: [], snapshots: [], settings: { timezone: 'UTC', observationStartedAt: null }, version: 1 });

function page(total: string) {
  const row = (chain: string, token: string, symbol: string, amount: string, value: string) =>
    `<div class="db-table-row"><div class="db-table-cell"><a href="/token/${chain}/${token}">${symbol}</a></div><div class="db-table-cell">$1</div><div class="db-table-cell">${amount}</div><div class="db-table-cell">${value}</div></div>`;
  return `<main><div class="HeaderInfo_address__x">${address}</div><div class="HeaderInfo_totalAssetInner__x">${total}</div>`
    + `<div class="ChainPopover_chainLable__x ChainPopover_isSelected__x"><div class="ChainPopover_chainLableText__x">All Chain</div></div><p>Data updated 1 min ago</p>`
    + `<div class="TokenWallet_container__x"><div class="db-table-header">${['Token', 'Price', 'Amount', 'USD Value'].map(text => `<div class="db-table-headerItem">${text}</div>`).join('')}</div>`
    + row('eth', USDC, 'USDC', '1,000', '$1,000.00') + row('eth', 'eth', 'ETH', '0.5', '$1,000.00') + row('eth', UNKNOWN, 'FAKE', '50', '$50.00') + '</div>'
    + `<div class="Project_project__x"><div id="arb_dolomite" class="ProjectTitle_projectTitle__x"><div class="ProjectTitle_name__x">Dolomite</div><div class="projectTitle-number">$10.00</div></div><div class="BookMark_bookmark__x">Locked</div></div></main>`;
}

function harness(saved: PortfolioData & { version: number }, claims: Record<string, boolean> = {}, backfill: string[] = []) {
  const writes: { name: string; params: Record<string, unknown> }[] = [];
  const rpc: Database = async <T>(name: string, params: Record<string, unknown> = {}) => {
    writes.push({ name, params });
    if (name === 'get_portfolio') return structuredClone(saved) as T;
    if (name === 'acquire_refresh') return { status: 'acquired', runId: 'run', leaseToken: 'lease', version: 1, cursor: 0 } as T;
    if (name === 'reserve_browser_attempt') return { status: 'acquired', attemptId: 'attempt' } as T;
    if (name === 'claim_quote_refresh') return (claims[params.p_source as string] ?? false) as T;
    if (name === 'claim_price_backfill') return backfill as T;
    return {} as T;
  };
  return { rpc, writes, commit: () => writes.find(write => write.name === 'commit_portfolio')?.params };
}

describe('DefiLlama price adapter', () => {
  it('identifies tokens by chain and contract, and native coins by their CoinGecko id', () => {
    expect(cryptoInstrument({ chainId: '1', contractAddress: USDC.toUpperCase().replace('0X', '0x'), native: false, symbol: 'USDC' }))
      .toMatchObject({ id: `defillama:1:${USDC}`, provider: 'defillama', providerId: `ethereum:${USDC}`, contractAddress: USDC, native: false, currency: 'USD' });
    expect(cryptoInstrument({ chainId: '999', contractAddress: null, native: true, symbol: 'HYPE' })).toMatchObject({ id: 'defillama:999:native', providerId: 'coingecko:hyperliquid', chainId: '999', native: true });
    expect(cryptoInstrument({ chainId: '137', contractAddress: null, native: true, symbol: 'POL' })?.providerId).toBe('coingecko:polygon-ecosystem-token');
    expect(cryptoInstrument({ chainId: '424242', contractAddress: USDC, native: false, symbol: 'X' })).toBeNull();
    expect(cryptoInstrument({ chainId: '1', contractAddress: USDC, native: true, symbol: 'X' })).toBeNull();
    expect(cryptoInstrument({ chainId: '1', contractAddress: null, native: false, symbol: 'X' })).toBeNull();
  });

  it('batches one request, keeps confident prices and drops the rest', async () => {
    const usdc = cryptoInstrument({ chainId: '1', contractAddress: USDC, native: false, symbol: 'USDC' })!;
    const eth = cryptoInstrument({ chainId: '1', contractAddress: null, native: true, symbol: 'ETH' })!;
    const thin = cryptoInstrument({ chainId: '1', contractAddress: UNKNOWN, native: false, symbol: 'FAKE' })!;
    const urls: string[] = [];
    const now = new Date();
    const prices = await fetchCryptoPrices([usdc, eth, thin], async (input) => {
      urls.push(String(input));
      return llama({ [`ethereum:${USDC}`]: { price: 0.9999, symbol: 'USDC', timestamp: seconds(), confidence: 0.99 },
        'coingecko:ethereum': { price: 1e-7, symbol: 'ETH', timestamp: seconds(), confidence: 0.99 },
        [`ethereum:${UNKNOWN}`]: { price: 5, symbol: 'FAKE', timestamp: seconds(), confidence: 0.5 } });
    }, now);
    expect(urls).toEqual([`https://coins.llama.fi/prices/current/ethereum:${USDC},coingecko:ethereum,ethereum:${UNKNOWN}?searchWidth=4h`]);
    expect(prices.get(usdc.id)?.quote).toMatchObject({ id: usdc.id, instrumentId: usdc.id, price: '0.9999', kind: 'delayed', source: 'DefiLlama', currency: 'USD', stale: false });
    expect(prices.get(eth.id)?.quote.price).toBe('0.0000001');
    expect(prices.has(thin.id)).toBe(false);
  });

  it('reports rate limits and invalid responses without leaking them', async () => {
    const usdc = cryptoInstrument({ chainId: '1', contractAddress: USDC, native: false, symbol: 'USDC' })!;
    await expect(fetchCryptoPrices([usdc], async () => new Response('busy', { status: 429, headers: { 'retry-after': '30' } }))).rejects.toMatchObject({ code: 'crypto_rate_limited' });
    await expect(fetchCryptoPrices([usdc], async () => new Response('<html>'))).rejects.toMatchObject({ code: 'crypto_invalid_response' });
    expect(await fetchCryptoPrices([{ ...usdc, providerId: 'ethereum:0x1,coingecko:bitcoin' }], async () => { throw new Error('no request expected'); })).toEqual(new Map());
  });

  it('loads 30 days every four hours and the last week hourly, in pairs of coins within the 500-point limit', async () => {
    const tokens = ['1', '56', '999'].map(chainId => cryptoInstrument({ chainId, contractAddress: null, native: true, symbol: 'X' })!);
    const urls: string[] = [];
    const start = seconds() - 3600;
    const history = await fetchCryptoHistory(tokens, async (input) => {
      urls.push(String(input));
      return llama(Object.fromEntries(String(input).split('/chart/')[1].split('?')[0].split(',').map(key => [key, { confidence: 0.99, prices: [{ timestamp: start + 1800, price: 2 }, { timestamp: start, price: 1 }, { timestamp: 'bad', price: 3 }] }])));
    });
    expect(urls).toHaveLength(4);
    expect(urls[0]).toContain('span=180&period=4h');
    expect(urls[2]).toContain('span=168&period=1h&searchWidth=600');
    // The same timestamp from both series is stored once.
    expect(history.get(tokens[2].id)).toEqual([{ at: new Date(start * 1000).toISOString(), price: '1' }, { at: new Date((start + 1800) * 1000).toISOString(), price: '2' }]);
  });

  it('compares market and DeBank values only where DeBank rounding does not dominate', () => {
    expect(pricesAgree('5', '4.87')).toBe(true);
    expect(pricesAgree('20', '80')).toBe(true);
    expect(pricesAgree('1000', '1190')).toBe(true);
    expect(pricesAgree('1000', '1210')).toBe(false);
    expect(lockedByLabel('Locked')).toBe(true);
    expect(lockedByLabel('Vesting · Rewards')).toBe(true);
    expect(lockedByLabel('Staked · Liquidity Pool')).toBe(false);
    expect(lockedByLabel(null)).toBe(false);
  });
});

describe('DeBank amounts priced by the market', () => {
  it('values synced tokens by amount and market price, keeps DeBank values for the rest and adds up to the wallet total', async () => {
    const saved = empty();
    saved.accounts.push(wallet());
    const { rpc, writes, commit } = harness(saved);
    const result = await runRefresh(owner, 'manual', { accountId: wallet().id }, rpc, config, async (input) => String(input).startsWith('https://coins.llama.fi/')
      ? llama({ [`ethereum:${USDC}`]: { price: 0.9999, symbol: 'USDC', timestamp: seconds(), confidence: 0.99 }, 'coingecko:ethereum': { price: 1950, symbol: 'ETH', timestamp: seconds(), confidence: 0.99 } })
      : Response.json({ success: true, result: page('$2,065.00') }, { headers: { 'x-browser-ms-used': '1000' } }));
    expect(result).toMatchObject({ status: 'complete', errors: [] });
    const stored = writes.find(write => write.name === 'store_quotes')!;
    expect((stored.params.p_instruments as Instrument[]).map(instrument => instrument.id).sort()).toEqual([`defillama:1:${USDC}`, 'defillama:1:native']);
    expect((stored.params.p_quotes as Quote[]).map(quote => quote.price).sort()).toEqual(['0.9999', '1950']);
    expect(writes.findIndex(write => write.name === 'store_quotes')).toBeLessThan(writes.findIndex(write => write.name === 'commit_portfolio'));
    const state = commit()!.p_state as PortfolioData;
    expect(state.accounts[0]).toMatchObject({ valuationMode: 'detailed', totalValueUsd: '2065' });
    const byName = (name: string) => state.positions.find(position => position.name === name)!;
    expect(byName('USDC')).toMatchObject({ valuationMode: 'market', instrumentId: `defillama:1:${USDC}`, quantity: '1000', manualTotalValue: null, sourceValueUsd: '1000', version: 1, locked: false });
    expect(byName('USDC').privateInstrument).toBeUndefined();
    expect(byName('ETH')).toMatchObject({ valuationMode: 'market', instrumentId: 'defillama:1:native', sourceValueUsd: '1000' });
    expect(byName('FAKE')).toMatchObject({ valuationMode: 'manual_total', manualTotalValue: '50' });
    expect(byName('Dolomite')).toMatchObject({ valuationMode: 'manual_total', locked: true });
    // 999.9 + 975 market, 50 + 10 DeBank, and $5 of dust DeBank counts without a row.
    expect(commit()!.p_snapshot).toMatchObject({ valueUsd: '2039.9' });
    const valuation = evaluatePortfolio({ ...saved, ...state, instruments: stored.params.p_instruments as Instrument[],
      quotes: stored.params.p_quotes as Quote[], observations: commit()!.p_observations as PortfolioData['observations'] });
    expect(valuation.items.find(item => item.kind === 'unallocated')).toMatchObject({ name: 'Other tokens', valueUsd: '5', includedInTotal: true, availability: 'available' });
    expect(valuation.items.find(item => item.name === 'USDC')).toMatchObject({ source: 'market', priceKind: 'delayed', unitPrice: '0.9999', availability: 'available' });
    expect(valuation.items.find(item => item.name === 'Dolomite')).toMatchObject({ source: 'debank', availability: 'locked' });
  });

  it('keeps DeBank values when the market disagrees or DefiLlama is unavailable', async () => {
    const saved = empty();
    saved.accounts.push(wallet());
    const mismatch = harness(structuredClone(saved));
    const disagreeing = await runRefresh(owner, 'manual', { accountId: wallet().id }, mismatch.rpc, config, async (input) => String(input).startsWith('https://coins.llama.fi/')
      ? llama({ [`ethereum:${USDC}`]: { price: 1, symbol: 'USDC', timestamp: seconds(), confidence: 0.99 }, 'coingecko:ethereum': { price: 3000, symbol: 'ETH', timestamp: seconds(), confidence: 0.99 } })
      : Response.json({ success: true, result: page('$2,065.00') }, { headers: { 'x-browser-ms-used': '1000' } }));
    expect(disagreeing).toMatchObject({ status: 'partial', errors: [{ source: 'crypto', accountId: wallet().id, symbol: 'ETH', code: 'price_mismatch' }] });
    const state = mismatch.commit()!.p_state as PortfolioData;
    expect(state.positions.find(position => position.name === 'ETH')).toMatchObject({ valuationMode: 'manual_total', manualTotalValue: '1000' });
    expect(state.positions.find(position => position.name === 'USDC')).toMatchObject({ valuationMode: 'market' });

    const failedSync = harness({ ...saved, accounts: state.accounts, positions: state.positions });
    await runRefresh(owner, 'manual', { accountId: wallet().id }, failedSync.rpc, config,
      async input => String(input).includes('coins.llama.fi') ? llama({}) :
        Response.json({ success: true, result: page('$2,065.00') }, { headers: { 'x-browser-ms-used': '1000' } }));
    const next = failedSync.commit()!.p_state as PortfolioData;
    expect(next.positions.find(position => position.name === 'ETH')?.priceMismatch).toBe(true);

    const down = harness(structuredClone(saved));
    const unavailable = await runRefresh(owner, 'manual', { accountId: wallet().id }, down.rpc, config, async (input) => String(input).startsWith('https://coins.llama.fi/')
      ? new Response('down', { status: 503 }) : Response.json({ success: true, result: page('$2,065.00') }, { headers: { 'x-browser-ms-used': '1000' } }));
    expect(unavailable).toMatchObject({ status: 'partial', errors: [{ source: 'crypto', code: 'crypto_unavailable' }] });
    expect(down.writes.some(write => write.name === 'store_quotes')).toBe(false);
    expect(down.commit()!.p_snapshot).toMatchObject({ valueUsd: '2065' });
  });

  it('registers a restored ETH identity only after the provider confirms its market price', async () => {
    const saved = empty();
    const eth = { ...cryptoInstrument({ chainId: '1', contractAddress: null, native: true, symbol: 'ETH' })!, id: crypto.randomUUID() };
    saved.instruments.push(eth);
    const prices = await fetchCryptoPrices([eth], async () => llama({ 'coingecko:ethereum': { price: 2000, symbol: 'ETH', timestamp: seconds(), confidence: 1 } }));
    const { rpc, writes } = harness(saved);
    await storeWalletPrices(saved, prices, { bump: true }, rpc);
    expect(writes.find(write => write.name === 'store_quotes')?.params.p_instruments).toEqual([eth]);
  });

  it('prices wallet holdings hourly, moves DeBank-valued tokens to the market and loads their history once', async () => {
    const saved = empty();
    const account: Account = { ...wallet(), valuationMode: 'detailed', totalValueUsd: '2000', observationId: '31111111-1111-4111-8111-111111111111', stale: false };
    saved.accounts.push(account);
    saved.observations.push({ id: account.observationId!, ownerId: owner, accountId: account.id, positionId: null, source: 'debank', observedAt: new Date().toISOString(), fetchedAt: new Date().toISOString(), sourceAge: 'just now', parserVersion: 'test', totalValueUsd: '2000', detailComplete: false });
    const eth = cryptoInstrument({ chainId: '1', contractAddress: null, native: true, symbol: 'ETH' })!;
    saved.instruments.push(eth);
    const old = new Date(Date.now() - 2 * 3_600_000).toISOString();
    saved.quotes.push({ id: eth.id, instrumentId: eth.id, currency: 'USD', price: '1900', kind: 'delayed', source: 'DefiLlama', observedAt: old, fetchedAt: old, dataDate: null, stale: false });
    const base: Position = { id: '41111111-1111-4111-8111-111111111111', ownerId: owner, accountId: account.id, instrumentId: eth.id, name: 'ETH', assetType: 'crypto', kind: 'standard', direction: 'asset', quantity: '0.5', valuationMode: 'market', currency: 'USD', manualUnitPrice: null, manualTotalValue: null, sourceValueUsd: '1000', chainId: '1', protocol: null, pool: null, observedAt: new Date().toISOString(), priceObservedAt: null, observationId: account.observationId, source: 'debank', stale: false, note: '', unlockAt: null, locked: false, withdrawalRestriction: '', closed: false, version: 3 };
    const usdc: Position = { ...base, id: '41111111-1111-4111-8111-111111111112', instrumentId: null, name: 'USDC', quantity: '1000', valuationMode: 'manual_total', manualTotalValue: '1000', sourceValueUsd: undefined, version: 2,
      privateInstrument: { id: `token:eth:${USDC}`, assetType: 'crypto', name: 'USDC', symbol: 'USDC', currency: 'USD', quoteUnitFactor: '1', provider: 'DeBank', providerId: `token:eth:${USDC}`, exchange: null, isin: null, chainId: '1', contractAddress: USDC, native: false, iconUrl: null } };
    delete usdc.sourceValueUsd;
    saved.positions.push(base, usdc);
    const { rpc, writes, commit } = harness(saved, { [`crypto:${owner}`]: true }, [eth.id]);
    const urls: string[] = [];
    const result = await runRefresh(owner, 'cron', {}, rpc, config, async (input) => {
      urls.push(String(input));
      if (String(input).includes('/chart/')) return llama({ 'coingecko:ethereum': { confidence: 0.99, prices: [{ timestamp: seconds() - 86_400, price: 1800 }] } });
      return llama({ [`ethereum:${USDC}`]: { price: 1, symbol: 'USDC', timestamp: seconds(), confidence: 0.99 }, 'coingecko:ethereum': { price: 2000, symbol: 'ETH', timestamp: seconds(), confidence: 0.99 } });
    });
    expect(result).toMatchObject({ status: 'complete' });
    expect(urls.every(url => url.startsWith('https://coins.llama.fi/'))).toBe(true);
    expect(writes.some(write => write.name === 'reserve_browser_attempt')).toBe(false);
    const stored = writes.find(write => write.name === 'store_quotes')!.params;
    expect((stored.p_instruments as Instrument[]).map(instrument => instrument.id)).toEqual([`defillama:1:${USDC}`]);
    expect((stored.p_quotes as Quote[]).map(quote => quote.id).sort()).toEqual([`defillama:1:${USDC}`, 'defillama:1:native']);
    expect(writes.find(write => write.name === 'store_price_history')?.params).toMatchObject({ p_completed: [eth.id], p_points: [{ instrumentId: eth.id, price: '1800' }] });
    const state = commit()!.p_state as PortfolioData;
    expect(state.positions.find(position => position.name === 'USDC')).toMatchObject({ valuationMode: 'market', sourceValueUsd: '1000', version: 3 });
    expect(state.positions.find(position => position.name === 'ETH')).toMatchObject({ version: 3 });
    expect(commit()!.p_snapshot).toMatchObject({ valueUsd: '2000', detailed: false });

    const mismatch = harness(saved, { [`crypto:${owner}`]: true });
    const hourly = await runRefresh(owner, 'cron', {}, mismatch.rpc, config, async () =>
      llama({ [`ethereum:${USDC}`]: { price: 3, symbol: 'USDC', timestamp: seconds(), confidence: 0.99 } }));
    expect(mismatch.commit()?.p_state).toMatchObject({ positions: expect.arrayContaining([expect.objectContaining({ name: 'USDC', priceMismatch: true })]) });
    expect(hourly).toMatchObject({ status: 'partial', errors: [{ source: 'crypto', accountId: account.id, symbol: 'USDC', code: 'price_mismatch' }] });
  });

  it('flags a market move without replacing its price, and only clears the flag on a new, agreeing quote', async () => {
    const state = empty();
    state.accounts.push({ ...wallet(), valuationMode: 'detailed', stale: false });
    const eth = cryptoInstrument({ chainId: '1', contractAddress: null, native: true, symbol: 'ETH' })!;
    state.instruments.push(eth);
    state.positions.push(newPosition({ id: crypto.randomUUID(), accountId: wallet().id, ownerId: owner, name: 'ETH',
      instrumentId: eth.id, source: 'debank', assetType: 'crypto', valuationMode: 'market', quantity: '1',
      sourceValueUsd: '100', observedAt: new Date().toISOString() }));
    const check = async (price: number, age = 0) => {
      const prices = await fetchCryptoPrices([eth], async () => llama({
        'coingecko:ethereum': { price, timestamp: seconds() - age, confidence: 1, symbol: 'ETH' }
      }));
      return priceWalletHoldings(state, prices, { bump: true });
    };
    expect((await check(1000)).mismatches).toMatchObject([{ symbol: 'ETH', code: 'market_price_mismatch' }]);
    expect(state.positions[0]).toMatchObject({ priceMismatch: true, valuationMode: 'market', sourceValueUsd: '100' });
    expect(state.quotes[0].price).toBe('1000');
    const version = state.positions[0].version;
    priceWalletHoldings(state, new Map(), { bump: true });
    await check(100, 3600);
    expect(state.positions[0]).toMatchObject({ priceMismatch: true, version });
    // A smaller balance is exempt from new warnings, but it cannot mask a known bad token match.
    state.positions[0].sourceValueUsd = '10';
    await check(1000);
    expect(state.positions[0].priceMismatch).toBe(true);
    await check(12);
    expect(state.positions[0].priceMismatch).toBeUndefined();
    expect(state.positions[0].version).toBe(version + 1);
    state.positions[0].observedAt = new Date(Date.now() - 2 * 86_400_000).toISOString();
    expect((await check(1000)).mismatches).toHaveLength(0);
  });

  it('waits for the hourly slot before pricing again', async () => {
    const saved = empty();
    const eth = cryptoInstrument({ chainId: '1', contractAddress: null, native: true, symbol: 'ETH' })!;
    saved.instruments.push(eth);
    saved.accounts.push({ ...wallet(), kind: 'exchange', address: null, source: 'manual', valuationMode: 'detailed' });
    saved.positions.push({ id: '51111111-1111-4111-8111-111111111111', ownerId: owner, accountId: wallet().id, instrumentId: eth.id, name: 'ETH', assetType: 'crypto', kind: 'standard', direction: 'asset', quantity: '1', valuationMode: 'market', currency: 'USD', manualUnitPrice: null, manualTotalValue: null, chainId: '1', protocol: null, pool: null, observedAt: new Date().toISOString(), priceObservedAt: null, observationId: null, source: 'manual', stale: false, note: '', unlockAt: null, withdrawalRestriction: '', closed: false, version: 1 });
    const { rpc, writes } = harness(saved);
    await runRefresh(owner, 'open', {}, rpc, config, async () => { throw new Error('no provider call expected'); });
    expect(writes.find(write => write.name === 'claim_quote_refresh' && write.params.p_source === `crypto:${owner}`)).toBeDefined();
    expect(writes.some(write => write.name === 'commit_portfolio')).toBe(false);
  });

  it('converts consistent holdings once and leaves mismatched ones on DeBank values', () => {
    const state = empty();
    state.accounts.push({ ...wallet(), valuationMode: 'detailed' });
    const token = (symbol: string, contract: string, value: string, direction: Position['direction'] = 'asset'): Position => ({ id: crypto.randomUUID(), ownerId: owner, accountId: wallet().id, instrumentId: null, name: symbol, assetType: 'crypto', kind: 'defi', direction, quantity: '100', valuationMode: 'manual_total', currency: 'USD', manualUnitPrice: null, manualTotalValue: value, chainId: '1', protocol: 'Aave V3', pool: 'Supplied', observedAt: new Date().toISOString(), priceObservedAt: null, observationId: null, source: 'debank', stale: false, note: '', unlockAt: null, withdrawalRestriction: '', closed: false, version: 1,
      privateInstrument: { id: symbol, assetType: 'crypto', name: symbol, symbol, currency: 'USD', quoteUnitFactor: '1', provider: 'DeBank', providerId: symbol, exchange: null, isin: null, chainId: '1', contractAddress: contract, native: false, iconUrl: null } });
    state.positions.push(token('USDC', USDC, '100', 'liability'), token('FAKE', UNKNOWN, '100'));
    const quote = (contract: string, price: string): [string, { quote: Quote; symbol: string }] => [`defillama:1:${contract}`, { symbol: 'X', quote: { id: `defillama:1:${contract}`, instrumentId: `defillama:1:${contract}`, currency: 'USD', price, kind: 'delayed', source: 'DefiLlama', observedAt: new Date().toISOString(), fetchedAt: new Date().toISOString(), dataDate: null, stale: false } }];
    const result = priceWalletHoldings(state, new Map([quote(USDC, '1.001'), quote(UNKNOWN, '3')]), { bump: true });
    expect(result).toMatchObject({ converted: 1, mismatches: [{ symbol: 'FAKE' }] });
    expect(state.positions[0]).toMatchObject({ direction: 'liability', valuationMode: 'market', sourceValueUsd: '100', version: 2, kind: 'defi' });
    expect(state.instruments.map(instrument => instrument.id)).toEqual([`defillama:1:${USDC}`]);
    expect(evaluatePortfolio(state).items.find(item => item.positionId === state.positions[0].id)?.valueUsd).toBe('-100.1');
    expect(priceWalletHoldings(state, new Map(), { bump: true }).converted).toBe(0);
  });
});
