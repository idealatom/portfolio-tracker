import { expect, test } from '@playwright/test';
import { newInstrument, newObservation, newPosition } from '../../src/lib/domain/records.ts';
import type { Account, PortfolioData } from '../../src/lib/domain/types.ts';

test('reviews each outdated value and updates it through its own source', async ({ page }, testInfo) => {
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
  await page.goto('/');
  await page.evaluate(state => sessionStorage.setItem('portfolio-demo', JSON.stringify({ state, version: 1 })), data);
  await page.reload();
  const badge = page.getByRole('button', { name: /Includes stale values · Review 3/ });
  await badge.click();
  const review = page.locator('#valuation-review');
  await expect(review.locator('summary')).toBeFocused();
  await expect(review.getByRole('button', { name: 'Refresh prices & rates' })).toBeEnabled();
  await expect(review.getByRole('button', { name: 'Sync DeBank' })).toBeEnabled();
  await expect(review.getByText('Main wallet · DeBank balances')).toBeVisible();
  await expect(review.getByText(/Last price/)).toBeVisible();
  await expect(review.getByText(/Last DeBank sync/)).toBeVisible();
  await expect(review.getByText(/Value confirmed/)).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('valuation-review.png'), animations: 'disabled', scale: 'css' });
  await review.getByRole('button', { name: 'Apple', exact: true }).click();
  const detail = page.getByRole('dialog', { name: 'Apple' });
  await expect(detail.getByText('Price is out of date')).toBeVisible();
  const refresh = detail.getByRole('button', { name: 'Refresh prices & rates' });
  await refresh.scrollIntoViewIfNeeded();
  await page.screenshot({ path: testInfo.outputPath('valuation-refresh-detail.png'), animations: 'disabled', scale: 'css' });
  await refresh.click();
  await expect(page.getByText(/Market data refreshes on a running server/)).toBeVisible();
  await page.keyboard.press('Escape');
  await review.getByRole('button', { name: 'Confirm unchanged' }).click();
  await expect(review.getByText('Needs review · 2')).toBeVisible();
  await expect(review.getByText('Equipment fund')).toHaveCount(0);
  await expect(review.getByRole('button', { name: 'Apple', exact: true })).toBeVisible();
  await expect(review.getByRole('button', { name: 'Ethereum', exact: true })).toBeVisible();
});
