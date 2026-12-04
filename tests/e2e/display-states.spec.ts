import { expect, test } from '@playwright/test';
import type { PortfolioData, Position } from '../../src/lib/domain/types.ts';

test('keeps investment totals within narrow dialogs and explains wallet and FX status', async ({ page }) => {
  const ownerId = '00000000-0000-4000-8000-000000000001';
  const broker = '00000000-0000-4000-8000-000000000002';
  const handKept = '00000000-0000-4000-8000-000000000003';
  const emptyWallet = '00000000-0000-4000-8000-000000000004';
  const archived = '00000000-0000-4000-8000-000000000005';
  const time = new Date().toISOString();
  const base = { ownerId, valuationMode: 'detailed', totalValueUsd: null, totalObservedAt: null, observationId: null, detailComplete: true, stale: false, archived: false, version: 1 } as const;
  const position: Position = { id: 'investment', ownerId, accountId: broker, instrumentId: null, name: 'Long-term investment', assetType: 'private',
    kind: 'standard', direction: 'asset', quantity: '12345.8', valuationMode: 'manual_price', currency: 'USD',
    manualUnitPrice: '120000.0125', manualTotalValue: null, entryPrice: '19', profitFeePercent: '8', feePercent: '5', chainId: null, protocol: null, pool: null,
    observedAt: time, priceObservedAt: time, observationId: null, source: 'manual', stale: false, note: '',
    unlockAt: null, withdrawalRestriction: '', closed: false, version: 1 };
  const data: PortfolioData = {
    accounts: [
      { ...base, id: broker, name: 'Investment account', kind: 'broker', address: null, source: 'manual' },
      { ...base, id: handKept, name: 'Hand-kept wallet', kind: 'evm', address: `0x${'2'.repeat(40)}`, source: 'manual' },
      { ...base, id: emptyWallet, name: 'Empty wallet', kind: 'evm', address: `0x${'3'.repeat(40)}`, source: 'debank', totalValueUsd: '0', totalObservedAt: time, observationId: 'empty-sync' },
      { ...base, id: archived, name: 'Archived wallet', kind: 'evm', address: `0x${'4'.repeat(40)}`, source: 'debank', archived: true },
    ],
    positions: [position, { ...position, id: 'unpriced-cash', name: 'Cash with no rate', currency: 'EUR', assetType: 'cash', valuationMode: 'fx', manualUnitPrice: null, entryPrice: undefined, feePercent: undefined, profitFeePercent: undefined }],
    observations: [{ id: 'empty-sync', ownerId, accountId: emptyWallet, positionId: null, source: 'debank', observedAt: time, fetchedAt: time, sourceAge: 'just now', parserVersion: 'demo', totalValueUsd: '0', detailComplete: true }],
    snapshots: [], instruments: [], quotes: [], settings: { timezone: 'UTC', observationStartedAt: time }
  };
  await page.goto('/');
  await page.evaluate(state => sessionStorage.setItem('portfolio-demo', JSON.stringify({ state, version: 1 })), data);
  for (const width of [320, 360]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto('/assets');
    await page.getByRole('button', { name: /Long-term investment/ }).filter({ visible: true }).click();
    const investment = page.getByRole('region', { name: 'Investment', exact: true });
    const total = investment.locator('.total');
    await expect(total.getByText('Net profit / loss', { exact: true })).toBeVisible();
    expect(await total.evaluate(row => row.scrollWidth)).toBeLessThanOrEqual(await total.evaluate(row => row.clientWidth + 1));
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  }

  await page.goto('/assets');
  await page.getByRole('button', { name: /Cash with no rate/ }).filter({ visible: true }).click();
  const cash = page.getByRole('dialog');
  await expect(cash.getByText('No exchange rate from EUR to USD is available.')).toBeVisible();
  await expect(cash.getByText('USD per EUR', { exact: true })).toBeVisible();
  await expect(cash.getByText('Unit price', { exact: true })).toHaveCount(0);

  await page.goto('/accounts');
  const wallet = page.locator('.account-row').filter({ has: page.getByRole('button', { name: 'Empty wallet', exact: true }) });
  await expect(wallet.locator('time')).toHaveAttribute('datetime', time);
  await wallet.getByRole('button', { name: 'Empty wallet', exact: true }).click();
  const card = page.getByRole('dialog', { name: 'Empty wallet' });
  await expect(card.locator('.account-checked')).toContainText('Synced');
  await expect(card.locator('.account-checked')).not.toContainText('Not synced yet');
  await page.keyboard.press('Escape');

  await page.goto('/settings');
  const sources = page.locator('.source-list > div').filter({ hasText: 'DeBank wallets' });
  await expect(sources).toContainText('1 syncing · 1 kept by hand');

  // A review entry names the account that holds it.
  await page.goto('/');
  const review = page.locator('.attention-panel');
  await review.locator('summary').click();
  await expect(review.locator('li').filter({ hasText: 'Cash with no rate' })).toContainText('Investment account · Missing EUR exchange rate');
});
