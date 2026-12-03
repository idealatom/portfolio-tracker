import { expect, test } from '@playwright/test';
import type { Account, PortfolioData } from '../../src/lib/domain/types.ts';
import { newInstrument, newPosition } from '../../src/lib/domain/records.ts';
import type { WalletActivity, WalletMovement } from '../../src/lib/domain/wallet-activity.ts';

function movementFixture() {
  const at = '2026-11-28T12:20:00Z';
  const ownerId = '00000000-0000-4000-8000-000000000001';
  const account: Account = {
    id: '00000000-0000-4000-8000-000000000002', ownerId, name: 'Everyday wallet', kind: 'evm',
    address: '0x' + '1'.repeat(40), valuationMode: 'detailed', source: 'debank', totalValueUsd: null,
    totalObservedAt: null, detailComplete: true, observationId: null, stale: false, archived: false, version: 1
  };
  const savings = { ...account, id: '00000000-0000-4000-8000-000000000003', name: 'Savings wallet', address: '0x' + '2'.repeat(40) };
  const token = '0x' + '3'.repeat(40), external = '0x' + '4'.repeat(40);
  const identities = [
    newInstrument({id:'usd-eth',name:'USD Coin',symbol:'USDC',assetType:'crypto',chainId:'1',contractAddress:token}),
    newInstrument({id:'usd-op',name:'USD Coin',symbol:'USDC',assetType:'crypto',chainId:'10',contractAddress:token}),
    newInstrument({id:'weth-op',name:'Wrapped Ether',symbol:'WETH',assetType:'crypto',chainId:'10',contractAddress:'0x' + '5'.repeat(40)})
  ];
  const state: PortfolioData = { accounts: [account, savings],
    positions: identities.map((instrument, index) => newPosition({
      id:'00000000-0000-4000-8000-00000000000'+(4+index), ownerId, accountId:index ? account.id : savings.id,
      name:instrument.name, observedAt:new Date().toISOString(), assetType:'crypto', chainId:instrument.chainId,
      valuationMode:'manual_price', currency:'USD', manualUnitPrice:index===2 ? '2500' : '1', quantity:index ? '1' : '2450', instrumentId:instrument.id
    })), instruments: identities, observations: [], snapshots: [], quotes: [], settings: {timezone:'UTC',observationStartedAt:at} };
  const transfer: WalletMovement = { logIndex: 4, from: account.address!, to: savings.address, fromAccountId: account.id, toAccountId: savings.id,
    tokenId: token, quantity: '2450', rawQuantity: '2450000000', symbol: 'USDC' };
  const txHash = '0x' + 'a'.repeat(64);
  const activity: WalletActivity = {
    events: [
      { chainId: '1', txHash, blockNumber: 12345, at, movements: [transfer] },
      { chainId: '10', txHash, blockNumber: 42, at:'2026-11-27T11:10:00Z', movements: [
        { ...transfer, fromAccountId: undefined, from: external, toAccountId: account.id, to: account.address!, quantity: '1600', rawQuantity:'1600000000' },
        { ...transfer, logIndex: 5, tokenId: '0x' + '5'.repeat(40), fromAccountId: account.id, toAccountId: undefined, to: external,
          quantity: '0.75', rawQuantity:'750000000000000000', symbol:'WETH' }
      ] }
    ],
    nextBefore: null,
    scans: [{accountId:account.id, chainId:'1', checkedAt:at, completeThrough:at, pending:false, error:null}]
  };
  return { account, savings, state, activity, txHash, ownerId };
}

test('shows recent transfers across wallets and in the account before opening a position', async ({ page, baseURL }, testInfo) => {
  const { savings, state, activity, txHash, ownerId } = movementFixture();
  let checked = 0;
  const origin = 'http://wallet-activity.localhost';
  await page.route(origin + '/**', async route => {
    const url = new URL(route.request().url());
    if (url.pathname !== '/api') {
      await route.fulfill({response:await route.fetch({url:baseURL + url.pathname + url.search})});
      return;
    }
    const input = route.request().postDataJSON();
    let json;
    if (input.action === 'read' || input.action === 'refresh') json = {state,version:1,profile:{id:ownerId},history:{snapshots:false,holdings:false}};
    else if (input.action === 'position_history') json = {snapshots:[],prices:{}};
    else if (input.action === 'wallet_activity' || input.action === 'sync_wallet_activity') {
      if (input.action === 'sync_wallet_activity') { expect(input.accountId).toBe(savings.id); checked++; }
      json = { ...activity,
        events: activity.events.filter(e => !input.accountId || e.movements.some(m => m.fromAccountId === input.accountId || m.toAccountId === input.accountId)),
        scans: activity.scans.filter(s => !input.accountId || s.accountId === input.accountId)
      };
    } else throw Error('Unexpected request ' + input.action);
    await route.fulfill({json});
  });
  await page.goto(origin);
  const overview = page.getByRole('region', {name:'Wallet transfers'});
  const txs = overview.getByRole('listitem');
  await expect(txs).toHaveCount(2);
  await expect(txs.first()).toContainText('Everyday wallet');
  await expect(txs.first()).toContainText('Savings wallet');
  await expect(txs.first()).toContainText('2,450 USDC');
  await expect(txs.first().getByRole('link',{name:'USDC',exact:true})).toHaveAttribute('href', 'https://eth.blockscout.com/token/' + activity.events[0].movements[0].tokenId);
  await expect(txs.first().getByRole('link',{name:'Ethereum'})).toHaveAttribute('href','https://eth.blockscout.com/tx/' + txHash);
  await expect(txs.nth(1)).toContainText('1,600 USDC');
  await expect(txs.nth(1)).toContainText('0.75 WETH');
  await expect(txs.nth(1).getByRole('link',{name:'0x4444…4444'}).first()).toHaveAttribute('href',/\/address\/0x44/);
  await overview.evaluate(element => element.scrollIntoView({block:'center',behavior:'instant'}));
  await overview.screenshot({path:testInfo.outputPath('wallet-activity.png')});
  await txs.first().getByRole('button',{name:savings.name,exact:true}).click();
  const scoped = page.getByRole('dialog').getByRole('region',{name:'Wallet transfers'});
  await expect(scoped.getByRole('listitem')).toHaveCount(1);
  await expect(scoped).toContainText('2,450 USDC');
  await scoped.getByRole('button',{name:'Check now'}).click();
  await expect.poll(() => checked).toBe(1);
  await expect(scoped.getByRole('button',{name:'Check now'})).toBeEnabled();

});


test('deduplicates imported logs and hides a lookalike contract with the same symbol', async ({ page }) => {
  const { state, activity, account, savings } = movementFixture();
  const [event] = activity.events;
  const [{ fromAccountId, toAccountId, ...movement }] = event.movements;
  state.walletTransfers = [account, savings].map(wallet => ({
    accountId: wallet.id, walletAddress: wallet.address!, at: event.at, chainId: event.chainId, txHash: event.txHash,
    blockNumber: event.blockNumber, blockHash: '0x' + 'd'.repeat(64), ...movement
  }));
  state.walletTransfers.push({ ...state.walletTransfers[0], logIndex:5, tokenId:'0x' + '8'.repeat(40), quantity:'999',rawQuantity:'999000000' });
  await page.goto('/');
  await page.evaluate(data => sessionStorage.setItem('portfolio-demo', JSON.stringify({state:data,version:1})), state);
  await page.reload();
  const panel = page.getByRole('region', {name:'Wallet transfers'});
  await expect(panel.getByRole('listitem')).toHaveCount(1);
  await expect(panel.getByRole('link',{name:'USDC',exact:true})).toHaveCount(1);
  await expect(panel).toContainText('2,450 USDC');
  await expect(panel).not.toContainText('999 USDC');
  await panel.getByRole('button',{name:savings.name}).click();
  await expect(page.getByRole('dialog').getByRole('region',{name:'Wallet transfers'})).toContainText(account.name);
});
