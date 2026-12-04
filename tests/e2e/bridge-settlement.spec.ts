import { expect, test } from '@playwright/test';
import { bridgeFixture, initiationTx, tx } from '../fixtures/bridge-settlement.ts';
import { applyBridgeSettlement } from '../../src/lib/server/bridge-settlement.ts';

test('shows the verified Unichain withdrawal and Ethereum payout in overview and asset details', async ({ page, baseURL }, testInfo) => {
  const { state, position, account, verify } = bridgeFixture();
  account.name = 'Ethereum wallet';
  account.unverifiedZeroAt = new Date().toISOString();
  state.instruments[0].name = 'Wrapped Bitcoin';
  state.instruments[0].symbol = 'WBTC';
  position.name = 'Wrapped Bitcoin claim';
  applyBridgeSettlement(state, await verify(), new Date().toISOString());
  delete account.unverifiedZeroAt;
  const origin = 'http://settlement.localhost';
  const envelope = () => ({ state, version:position.version, profile:{id:account.ownerId}, history:{snapshots:false,holdings:true} });
  await page.route(origin + '/**', async route => {
    const url = new URL(route.request().url());
    if (url.pathname !== '/api') {
      await route.fulfill({ response:await route.fetch({ url:baseURL + url.pathname + url.search }) });
      return;
    }
    const input = route.request().postDataJSON();
    let json;
    if (input.action === 'read' || input.action === 'refresh') json = envelope();
    else if (input.action === 'wallet_activity') json = { events: [], scans: [], nextBefore: null };
    else if (input.action === 'position_history') json = {snapshots:[],prices:{}};
    else if (input.action === 'holding_history') json = {points:[]};
    else throw new Error('Unexpected action ' + input.action);
    await route.fulfill({json});
  });
  await page.goto(origin + '/');
  const checks = page.getByRole('region',{name:'Wallet balance checks'});
  await expect(checks.getByText('Settled bridge claims')).toBeVisible();
  await expect(checks.getByRole('link', { name: 'Unichain withdrawal' })).toHaveAttribute('href', 'https://unichain.blockscout.com/tx/' + initiationTx);
  await expect(checks.getByRole('link', { name: 'Ethereum payout receipt' })).toHaveAttribute('href', 'https://etherscan.io/tx/' + tx);
  await checks.screenshot({ path: testInfo.outputPath('bridge-auto.png') });
  await checks.getByRole('button', { name: position.name }).click();
  await expect(page.getByRole('dialog').getByRole('link', { name: 'Ethereum payout receipt' })).toBeVisible();
});
