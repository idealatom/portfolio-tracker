import { expect, test } from '@playwright/test';
import { bridgeFixture, tx } from '../fixtures/bridge-settlement.ts';
import { applyBridgeSettlement } from '../../src/lib/server/bridge-settlement.ts';

for (const automatic of [false, true]) test(automatic
  ? 'shows the automatically verified Unichain withdrawal and Ethereum payout'
  : 'previews a bridge payout, closes only on confirmation and reopens its receipt after another sync', async ({ page, baseURL }, testInfo) => {
  const { state, position, account, verify } = bridgeFixture();
  account.name = 'Ethereum wallet';
  account.unverifiedZeroAt = new Date().toISOString();
  state.instruments[0].name = 'Wrapped Bitcoin';
  state.instruments[0].symbol = 'WBTC';
  position.name = 'Wrapped Bitcoin claim';
  const initiation = '0x' + 'a'.repeat(64);
  if (automatic) {
    const proof = await verify();
    proof.evidence.initiationTransactionHash = initiation;
    applyBridgeSettlement(state, proof, new Date().toISOString());
    delete account.unverifiedZeroAt;
  }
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
    else if (input.action === 'preview_bridge_settlement' || input.action === 'settle_bridge_claim') {
      expect(input.positionId).toBe(position.id);
      expect(input.transactionHash).toBe(tx);
      const proof = await verify();
      if (input.action === 'preview_bridge_settlement') json = {evidence:proof.evidence,observedAt:proof.observedAt};
      else {
        applyBridgeSettlement(state,proof,new Date().toISOString());
        json = envelope();
      }
    } else throw new Error('Unexpected action ' + input.action);
    await route.fulfill({json});
  });
  await page.goto(origin + '/');
  const checks = page.getByRole('region',{name:'Wallet balance checks'});
  if (automatic) {
    await expect(checks.getByText('Auto-verified', { exact: false })).toBeVisible();
    await expect(checks.getByRole('link', { name: 'Unichain withdrawal' })).toHaveAttribute('href', 'https://unichain.blockscout.com/tx/' + initiation);
    await expect(checks.getByRole('link', { name: 'Ethereum payout receipt' })).toHaveAttribute('href', 'https://etherscan.io/tx/' + tx);
    await checks.screenshot({ path: testInfo.outputPath('bridge-auto.png') });
    return;
  }
  await checks.getByRole('button',{name:position.name}).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('button',{name:'Review withdrawal'}).click();
  await dialog.getByLabel('Ethereum payout transaction hash').fill(tx);
  await dialog.getByRole('button',{name:'Verify receipt'}).click();
  const preview = dialog.locator('section').filter({has:page.getByRole('heading',{name:'Unichain Bridge withdrawal',exact:true})});
  await expect(preview.getByText('0.25220013 WBTC')).toBeVisible();
  expect(position.closed).toBe(false);
  await preview.screenshot({path:testInfo.outputPath('bridge-review.png')});
  await preview.getByRole('button',{name:'Close paid claim'}).click();
  await expect(dialog.getByRole('heading',{name:'Bridge withdrawal settled'})).toBeVisible();
  expect(position.closed).toBe(true);
  await expect(dialog.getByRole('link',{name:'View Ethereum receipt'})).toHaveAttribute('href','https://etherscan.io/tx/' + tx);
  await dialog.getByRole('button',{name:'Close dialog'}).click();
  // The next successful sync clears its outstanding warning. Its past payout remains accessible.
  delete account.unverifiedZeroAt;
  await page.reload();
  await expect(checks.getByText('Awaiting verification')).toHaveCount(0);
  await expect(checks.getByText('Settled bridge claims')).toBeVisible();
  await checks.evaluate(element => element.scrollIntoView({block:'center',behavior:'instant'}));
  await checks.screenshot({path:testInfo.outputPath('bridge-receipt.png')});
  await checks.getByRole('button',{name:position.name}).click();
  await expect(dialog.getByRole('heading',{name:'Bridge withdrawal settled'})).toBeVisible();
});
