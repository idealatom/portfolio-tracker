import { expect, test } from '@playwright/test';
import { newInstrument, newObservation, newPosition } from '../../src/lib/domain/records.ts';
import type { Account, PortfolioData } from '../../src/lib/domain/types.ts';

function reviewFixture() {
  const ownerId = '00000000-0000-4000-8000-000000000001';
  const old = new Date(Date.now() - 12 * 86400000).toISOString();
  const broker: Account = {
    id: 'broker', ownerId, name: 'Investment account', kind: 'broker', source: 'manual', address: null,
    valuationMode: 'detailed', totalValueUsd: null, totalObservedAt: null, observationId: null,
    detailComplete: true, stale: false, archived: false, version: 1
  };
  const wallet: Account = { ...broker, id: 'wallet', name: 'Main wallet', kind: 'evm', source: 'debank',
    address: '0x' + '2'.repeat(40), observationId: 'sync', totalValueUsd: '1600', totalObservedAt: old };
  const usd = newPosition({ ownerId, id: 'manual', accountId: broker.id, name: 'Equipment fund', assetType: 'other',
    valuationMode: 'manual_total', manualTotalValue: '4500', observedAt: old, priceObservedAt: old, priceReminder: 'weekly' });
  const eth = newInstrument({ id: 'ethereum', name: 'Ethereum', symbol: 'ETH', assetType: 'crypto', native: true, chainId: '1' });
  const stock = newInstrument({ id: 'yahoo:AAPL', name: 'Apple', symbol: 'AAPL', assetType: 'equity', provider: 'yahoo', providerId: 'AAPL', exchange: 'NMS' });
  const data: PortfolioData = {
    accounts: [broker, wallet], quotes: [{ id: stock.id, instrumentId: stock.id, currency: 'USD', price: '205',
      kind: 'close', source: 'Yahoo Finance', observedAt: old, fetchedAt: old, dataDate: null, stale: true }],
    positions: [newPosition({ id: 'stock', ownerId, name: 'Apple', assetType: 'equity', accountId: broker.id,
      valuationMode: 'market', instrumentId: stock.id, observedAt: old, quantity: '10' }),
    { ...usd, id: 'eth', name: 'Ethereum', manualTotalValue: '1600', source: 'debank', assetType: 'crypto', accountId: wallet.id, observationId: 'sync', instrumentId: eth.id, chainId: '1' }, usd],
    snapshots: [], observations: [newObservation({ id: 'sync', ownerId, accountId: wallet.id, source: 'debank',
      observedAt: old, fetchedAt: old, parserVersion: 'demo', sourceAge: 'just now', totalValueUsd: '1600' })],
    instruments: [stock, eth], settings: { timezone: 'UTC', observationStartedAt: old }
  };
  return { ownerId, wallet, data };
}

test('reviews each outdated value and updates it through its own source', async ({ page }, testInfo) => {
  const { data } = reviewFixture();
  await page.goto('/');
  await page.evaluate(state => sessionStorage.setItem('portfolio-demo', JSON.stringify({ state, version: 1 })), data);
  await page.reload();
  const badge = page.getByRole('button', { name: /Includes stale values · Review 3/ });
  const review = page.locator('#valuation-review');
  await expect(review.getByRole('button', { name: 'Sync DeBank' })).toBeVisible();
  await badge.click();
  await expect(review.locator('summary')).toBeFocused();
  await expect(review.getByRole('button', { name: 'Refresh prices & rates' })).toBeEnabled();
  await expect(review.getByRole('button', { name: 'Sync DeBank' })).toBeEnabled();
  await expect(review.getByText('DeBank · Daily')).toBeVisible();
  await expect(review.getByText(/Price as of/)).toBeVisible();
  await expect(review.getByText(/Balance as of/)).toBeVisible();
  await expect(review.getByText(/Confirmed/)).toBeVisible();
  await review.screenshot({ path: testInfo.outputPath('valuation-review.png'), animations: 'disabled', scale: 'css' });
  await review.getByRole('button', { name: 'Apple', exact: true }).click();
  const detail = page.getByRole('dialog', { name: 'Apple' });
  await expect(detail.getByText('Price is out of date')).toBeVisible();
  const refresh = detail.getByRole('button', { name: 'Refresh prices & rates' });
  await refresh.scrollIntoViewIfNeeded();
  await page.screenshot({ path: testInfo.outputPath('valuation-refresh-detail.png'), animations: 'disabled', scale: 'css' });
  await refresh.click();
  await expect(page.getByText(/Market data refreshes on a running server/)).toBeVisible();
  await page.keyboard.press('Escape');
  await review.getByRole('button', { name: 'Confirm' }).click();
  await expect(review.getByText('Needs review · 2')).toBeVisible();
  await expect(review.getByText('Equipment fund')).toHaveCount(0);
  await expect(review.getByRole('button', { name: 'Apple', exact: true })).toBeVisible();
  await expect(review.getByRole('button', { name: 'Ethereum', exact: true })).toBeVisible();
});

test('uses the wallet sync from Needs review and shows why a balance could not update', async ({ page, baseURL }, testInfo) => {
  const { data, ownerId, wallet } = reviewFixture();
  const origin = 'http://review.localhost';
  let configured = true;
  let syncs = 0;
  let refresh: Record<string, unknown> | null = null;
  await page.route(origin + '/**', async route => {
    const url = new URL(route.request().url());
    if (url.pathname !== '/api') {
      await route.fulfill({ response: await route.fetch({ url: baseURL + url.pathname + url.search }) });
      return;
    }
    const input = route.request().postDataJSON();
    if (input.action === 'wallet_activity') return route.fulfill({ json: { events: [], scans: [], nextBefore: null } });
    if (input.action === 'position_history') return route.fulfill({ json: { snapshots: [], prices: {} } });
    if (input.action === 'refresh' && input.trigger === 'manual') {
      expect(input.accountId).toBe(wallet.id);
      syncs++;
      refresh = { status: 'partial', finishedAt: new Date().toISOString(), errors: [{
        source: 'debank', accountId: wallet.id, code: 'zero_unverified', message: 'DeBank returned an unconfirmed zero. Sync again or compare the wallet in DeBank.'
      }] };
    }
    await route.fulfill({ json: { state: data, version: 1, profile: { id: ownerId }, refresh,
      debank: configured ? { name: 'chrome', walletLimit: null } : null, history: { snapshots: false, holdings: false } } });
  });
  await page.goto(origin);
  const review = page.locator('#valuation-review');
  const walletGroup = review.getByRole('region', { name: 'Main wallet sync' });
  await walletGroup.getByRole('button', { name: 'Sync DeBank' }).click();
  const status = walletGroup.getByText('Balance unverified', { exact: true });
  await expect(status).toBeVisible();
  await expect(walletGroup.getByText(/zero total without confirming/)).toBeHidden();
  await status.click();
  await expect(walletGroup.getByText(/zero total without confirming/)).toBeVisible();
  await expect(walletGroup.getByRole('link', { name: 'Open in DeBank' })).toHaveAttribute('href', 'https://debank.com/profile/' + wallet.address);
  expect(syncs).toBe(1);
  await page.reload();
  await expect(status).toBeVisible();
  await (testInfo.project.name === 'mobile' ? walletGroup : review)
    .screenshot({ path: testInfo.outputPath('needs-review.png'), animations: 'disabled', scale: 'css' });
  configured = false;
  await page.reload();
  await expect(walletGroup.getByRole('link', { name: 'Sync settings' })).toHaveAttribute('href', '/settings');
  await expect(walletGroup.getByText('Setup required', { exact: true })).toBeVisible();
});
