import { expect, test } from '@playwright/test';
import { newInstrument, newPosition } from '../../src/lib/domain/records.ts';
import type { Account, PortfolioData } from '../../src/lib/domain/types.ts';

function walletFixture() {
  const ownerId = '00000000-0000-4000-8000-000000000001';
  const accountId = '00000000-0000-4000-8000-000000000002';
  const positionId = '00000000-0000-4000-8000-000000000003';
  const now = new Date().toISOString();
  const account: Account = {
    id: accountId, ownerId, name: 'Ethereum wallet', kind: 'evm', address: `0x${'1'.repeat(40)}`, valuationMode: 'detailed',
    source: 'manual', totalValueUsd: null, totalObservedAt: null, observationId: null, detailComplete: true, stale: false, archived: false, version: 1
  };
  const eth = newInstrument({ id: 'defillama:1:native', assetType: 'crypto', name: 'Ether', symbol: 'ETH', chainId: '1',
    provider: 'defillama', providerId: 'coingecko:ethereum', native: true });
  const position = newPosition({ id: positionId, ownerId, accountId, name: 'Ether', assetType: 'crypto', quantity: '1.5',
    valuationMode: 'market', currency: 'USD', chainId: '1', instrumentId: eth.id, observedAt: now });
  const data: PortfolioData = {
    accounts: [account], positions: [position], instruments: [eth], snapshots: [], observations: [],
    quotes: [{ id: eth.id, instrumentId: eth.id, price: '3200', currency: 'USD', kind: 'delayed', source: 'Demo',
      observedAt: now, fetchedAt: now, dataDate: null, stale: false }],
    holdingHistory: [
      { positionId, at: '2020-08-15T10:12:00.000Z', quantity: '1', unitPriceUsd: null, source: 'blockscout' },
      { positionId, at: '2021-06-09T14:05:00.000Z', quantity: '1.5', unitPriceUsd: '2590', source: 'blockscout' }
    ],
    settings: { timezone: 'UTC', observationStartedAt: now }
  };
  return { data, now };
}

test('values dated balances before tracking began and keeps the live holding intact', async ({ page }, testInfo) => {
  const { data, now } = walletFixture();
  await page.goto('/');
  await page.evaluate(state => sessionStorage.setItem('portfolio-demo', JSON.stringify({ state, version: 1 })), data);
  await page.goto('/assets');
  const open = () => page.getByRole('button', { name: /^Ether(?:\s|$)/ }).filter({ visible: true }).first().click();
  await open();
  const section = page.getByRole('region', { name: 'Holding history' });
  await expect(section.getByText('Unavailable')).toBeVisible();
  await section.getByRole('button', { name: 'Add dated balance' }).click();
  await section.getByLabel('Balance date').fill('2019-01-31');
  await section.getByLabel('Quantity held').fill('0.25');
  await section.getByLabel('Unit price').fill('108');
  await section.getByRole('button', { name: 'Save dated balance' }).click();
  await expect(section.getByRole('status')).toHaveText('Dated balance saved.');
  await expect(section.getByText('First recorded holding · Jan 31, 2019')).toBeVisible();
  await expect(section.getByText('$27.00')).toBeVisible();
  await expect(page.getByRole('button', { name: 'ALL', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await section.scrollIntoViewIfNeeded();
  await page.screenshot({ path: testInfo.outputPath('holding-history.png') });
  await page.reload();
  await open();
  await expect(section.getByText('$27.00')).toBeVisible();
  await section.getByRole('button', { name: 'Import transactions' }).click();
  await expect(section.getByRole('button', { name: 'Preview transactions' })).toBeDisabled();
  await expect(section.getByText(/require the running server/)).toBeVisible();
  const saved = await page.evaluate(() => JSON.parse(sessionStorage.getItem('portfolio-demo')!).state);
  expect(saved.positions[0]).toMatchObject({ quantity: '1.5', observedAt: now });
  expect(saved.snapshots).toEqual([]);
});

test('previews on-chain history, cancels, and applies only the reviewed balances', async ({ page, baseURL }, testInfo) => {
  const { data } = walletFixture();
  const manual = { at: '2019-01-31T00:00:00.000Z', quantity: '0.25', unitPriceUsd: '108', valueUsd: '27', source: 'manual' };
  const proposal = data.holdingHistory!.map(({ at, quantity, unitPriceUsd, source }) => ({
    at, quantity, unitPriceUsd, source, valueUsd: unitPriceUsd ? String(Number(quantity) * Number(unitPriceUsd)) : null
  }));
  const initial = { state: data, version: 1, profile: { id: data.accounts[0].ownerId }, history: { snapshots: false, holdings: true } };
  let applied = false;
  let previewCount = 0;
  // Same UI on a local, non-demo origin. Only the session API is replaced with a deterministic explorer response.
  const origin = 'http://history.localhost';
  await page.route(origin + '/**', async route => {
    const url = new URL(route.request().url());
    if (url.pathname !== '/api') {
      await route.fulfill({ response: await route.fetch({ url: baseURL + url.pathname + url.search }) });
      return;
    }
    const { action, positionId, previewId } = route.request().postDataJSON();
    let json;
    if (action === 'read' || action === 'refresh') json = initial;
    else if (action === 'position_history') json = { snapshots: [], prices: {} };
    else if (action === 'holding_history') json = { points: applied ? [manual, ...proposal] : [manual] };
    else if (action === 'preview_holding_history') {
      expect(positionId).toBe(data.positions[0].id);
      json = { points: proposal, previewId: 'scan-' + ++previewCount };
    } else if (action === 'backfill_holding_history') {
      expect(previewId).toBe('scan-2');
      expect(positionId).toBe(data.positions[0].id);
      applied = true;
      json = { points: [manual, ...proposal] };
    } else throw new Error('Unexpected action ' + action);
    await route.fulfill({ json });
  });
  await page.goto(origin + '/assets');
  await page.getByRole('button', { name: /^Ether(?:\s|$)/ }).filter({ visible: true }).first().click();
  const section = page.getByRole('region', { name: 'Holding history' });
  async function preview() {
    await section.getByRole('button', { name: 'Import transactions' }).click();
    await section.getByRole('button', { name: 'Preview transactions' }).click();
    await expect(section.getByRole('table', { name: 'Import preview' }).getByRole('row')).toHaveCount(3);
  }
  await preview();
  await expect(section).toContainText('1 without a historical USD price.');
  await section.getByRole('button', { name: 'Cancel' }).click();
  expect(applied).toBe(false);
  await expect(section.getByRole('table', { name: 'Dated balances' }).getByRole('row')).toHaveCount(2);
  await preview();
  await section.getByRole('table', { name: 'Import preview' }).scrollIntoViewIfNeeded();
  await page.screenshot({ path: testInfo.outputPath('transaction-import.png') });
  await section.getByRole('button', { name: 'Apply history' }).click();
  await expect(section.getByRole('table', { name: 'Dated balances' }).getByRole('row')).toHaveCount(4);
  expect(applied).toBe(true);
  await expect(section.getByText('History updated · 2 on-chain balance entries.')).toBeVisible();
});

test('follows a token counterparty, annotates a related exchange leg and reopens the evidence', async ({ page }, testInfo) => {
  const { data } = walletFixture();
  const token = data.instruments[0], position = data.positions[0], plan = data.holdingHistory!;
  Object.assign(token, { name: 'Wrapped Bitcoin', symbol: 'WBTC', native: false, contractAddress: '0x' + 'b'.repeat(40) });
  position.name = token.name;
  const leg = { chainId: '1', contractAddress: token.contractAddress!, transactionHash: '0x' + 'a'.repeat(64), logIndex: 4,
    direction: 'sent' as const, counterparty: '0x' + 'c'.repeat(40), quantity: '0.5' };
  plan[0].transfers = [{ ...leg, transactionHash: '0x' + 'f'.repeat(64), direction: 'received', quantity: '1' }];
  Object.assign(plan[1], { quantity: '0.5', unitPriceUsd: '42000', transfers: [leg] });
  await page.goto('/');
  await page.evaluate(state => sessionStorage.setItem('portfolio-demo', JSON.stringify({ state, version: 1 })), data);
  await page.goto('/assets');
  const open = () => page.getByRole('button', { name: /^Wrapped Bitcoin/ }).filter({ visible: true }).first().click();
  await open();
  const section = page.getByRole('region', { name: 'Token transfers' });
  await expect(section.getByText('Sent 0.5 WBTC')).toBeVisible();
  const entry = section.getByRole('listitem').first();
  await expect(entry.getByRole('link', { name: /Ethereum transaction/ })).toHaveAttribute('href','https://eth.blockscout.com/tx/' + leg.transactionHash);
  await expect(entry.getByRole('link').first()).toHaveAttribute('href','https://eth.blockscout.com/address/' + leg.counterparty + '?tab=token_transfers');
  await entry.getByRole('button', { name:'Add transfer note' }).click();
  await entry.getByLabel('Transfer note', { exact:true }).fill('Exchange deposit · withdrawal to card account');
  await entry.getByLabel('Related network').selectOption('10');
  await entry.getByLabel('Related transaction').fill('0x' + 'd'.repeat(64));
  await entry.getByRole('button', { name:'Save note' }).click();
  await expect(entry.getByText('Owner note')).toBeVisible();
  await page.reload(); await open();
  await expect(entry.getByRole('link',{name:/Related Optimism transaction/})).toHaveAttribute('href','https://explorer.optimism.io/tx/0x' + 'd'.repeat(64));
  await section.scrollIntoViewIfNeeded();
  await section.screenshot({ path:testInfo.outputPath('token-evidence.png') });
});

test('shows an unresolved protocol balance beside a finalized direct wallet exit', async ({ page }, testInfo) => {
  const { data } = walletFixture();
  const account = data.accounts[0], position = data.positions[0];
  account.source = 'debank'; account.unverifiedZeroAt = '2026-01-15T16:30:00Z';
  account.totalValueUsd = '5000'; account.totalObservedAt = '2026-01-14T10:00:00Z';
  Object.assign(position, { name:'Wrapped token', source:'debank', closed:true, quantity:'0' });
  data.positions.push(newPosition({ id:'00000000-0000-4000-8000-000000000004', ownerId:account.ownerId, accountId:account.id,
    name:'Locked deposit', protocol:'Example bridge', pool:'Claim pending', kind:'defi', assetType:'crypto', source:'debank',
    observedAt:'2026-01-14T10:00:00Z', valuationMode:'manual_total', manualTotalValue:'5000', stale:true }));
  data.observations.push({ id:'00000000-0000-4000-8000-000000000005',ownerId:account.ownerId, accountId:account.id,positionId:position.id,
    observedAt:account.unverifiedZeroAt!,fetchedAt:account.unverifiedZeroAt!,source:'debank',sourceAge:null,parserVersion:'test',totalValueUsd:'0',detailComplete:true,
    onchainZero:{chainId:'1',address:account.address!,contractAddress:null,blockNumber:7654321,blockHash:'0x'+'a'.repeat(64),
      previousQuantity:'0.75',previousValueUsd:'1700',debankObservationId:'00000000-0000-4000-8000-000000000006'} });
  await page.goto('/');
  await page.evaluate(state => sessionStorage.setItem('portfolio-demo', JSON.stringify({ state, version: 1 })), data);
  await page.reload();
  const review = page.getByRole('region', {name:'Wallet balance checks'});
  await expect(review.getByText('Awaiting verification')).toBeVisible();
  await expect(review.getByText('In total')).toBeVisible();
  await expect(review.getByText('Example bridge · Claim pending')).toBeVisible();
  await expect(review.getByRole('link',{name:'Finalized block 7654321'})).toHaveAttribute('href',/block\/0x[a]{64}$/);
  await review.scrollIntoViewIfNeeded();
  await review.screenshot({path:testInfo.outputPath('balance-checks.png')});
  await review.getByRole('button',{name:'Wrapped token'}).click();
  await expect(page.getByRole('dialog').getByText('Closed position.',{exact:true})).toBeVisible();
});
