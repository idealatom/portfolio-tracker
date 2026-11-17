import { test, expect } from '@playwright/test';
import type { Account, PortfolioData } from '../../src/lib/domain/types.ts';

test('uses the full address to color wallet icons with matching prefixes', async ({ page }, testInfo) => {
  const ownerId = '00000000-0000-4000-8000-000000000001';
  const wallet = (id: string, address: string, name: string): Account => ({
    id, ownerId, name, kind: 'evm', address, valuationMode: 'detailed', source: 'manual',
    totalValueUsd: null, totalObservedAt: null, observationId: null, detailComplete: false,
    stale: false, archived: false, version: 1
  });
  const data: PortfolioData = {
    accounts: [
      wallet('00000000-0000-4000-8000-000000000002', `0x6a${'1'.repeat(38)}`, 'Travel wallet'),
      wallet('00000000-0000-4000-8000-000000000003', `0x6a${'2'.repeat(38)}`, 'Savings wallet'),
      wallet('00000000-0000-4000-8000-000000000004', `0x45${'3'.repeat(38)}`, 'Everyday wallet'),
      wallet('00000000-0000-4000-8000-000000000005', `0x12${'4'.repeat(38)}`, 'Hardware wallet')
    ],
    positions: [], observations: [], instruments: [], quotes: [], snapshots: [],
    settings: { timezone: 'UTC', observationStartedAt: null }
  };
  await page.goto('/accounts');
  await page.evaluate(state => sessionStorage.setItem('portfolio-demo', JSON.stringify({ state, version: 1 })), data);
  await page.reload();
  const icons = page.locator('.account-row .wallet-icon');
  await expect(icons).toHaveCount(4);
  await expect(icons.nth(0)).toHaveText('6A');
  await expect(icons.nth(1)).toHaveText('6A');
  const colors = await icons.evaluateAll(nodes => nodes.map(node => getComputedStyle(node).backgroundColor));
  expect(colors[0]).not.toBe(colors[1]);
  await page.screenshot({ path: testInfo.outputPath('wallet-icons.png'), fullPage: true });
  await page.reload();
  expect(await icons.evaluateAll(nodes => nodes.map(node => getComputedStyle(node).backgroundColor))).toEqual(colors);
});
