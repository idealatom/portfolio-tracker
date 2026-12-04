import { expect, test } from '@playwright/test';
import { createSnapshot } from '../../src/lib/domain/history.ts';
import { newInstrument, newPosition } from '../../src/lib/domain/records.ts';
import type { PortfolioData } from '../../src/lib/domain/types.ts';

test('overview separates changes by cause and keeps recorded corrections visible', async ({ page }, testInfo) => {
  const ownerId = '00000000-0000-4000-8000-000000000001';
  const accountId = '00000000-0000-4000-8000-000000000002';
  const day = (ago: number) => new Date(Date.now() - ago * 86_400_000).toISOString();
  const instrument = newInstrument({ id: 'demo-eth', name: 'Ethereum', symbol: 'ETH', assetType: 'crypto', chainId: '1', native: true });
  const data: PortfolioData = {
    accounts: [{ id: accountId, ownerId, name: 'Demo holdings', kind: 'exchange', source: 'binance', address: null, valuationMode: 'detailed',
      totalValueUsd: null, totalObservedAt: null, observationId: null, detailComplete: true, stale: false, archived: false, version: 1 }],
    positions: [], instruments: [instrument], quotes: [], observations: [], snapshots: [], settings: { timezone: 'UTC', observationStartedAt: day(6) }
  };
  const coin = newPosition({ id: 'demo-asset', ownerId, accountId, name: 'Ethereum', assetType: 'crypto', currency: 'USD',
    instrumentId: instrument.id, valuationMode: 'market', observedAt: day(6), quantity: '10', source: 'binance', version: 1 });
  const manual = newPosition({ id: 'demo-manual', ownerId, accountId, name: 'Manual appraisal', assetType: 'other', currency: 'USD',
    valuationMode: 'manual_total', manualTotalValue: '700', observedAt: day(4), quantity: null, version: 1 });
  const snapshot = (ago: number, price: string, quantity: string, appraisal: boolean) => {
    const timestamp = day(ago);
    data.quotes = [{ id: `demo-quote-${ago}`, instrumentId: instrument.id, kind: 'realtime', currency: 'USD', source: 'Demo',
      price, observedAt: timestamp, fetchedAt: timestamp, dataDate: null, stale: false }];
    data.positions = [{ ...coin, quantity, observedAt: timestamp }, ...(appraisal ? [manual] : [])];
    return createSnapshot(data, { id: `demo-${ago}`, ownerId, timestamp, reason: 'manual', idempotencyKey: `demo-${ago}` });
  };
  data.snapshots = [snapshot(6, '300', '10', false), snapshot(5, '365', '10', false), snapshot(4, '365', '10', true), snapshot(3, '365', '13', true),
    { ...snapshot(2, '365', '11', true), correction: { label: 'Duplicate balance removed', effectiveAt: day(3), amountUsd: '-730' } },
    snapshot(1, '340', '11', true)];

  await page.goto('/');
  await page.evaluate(state => sessionStorage.setItem('portfolio-demo', JSON.stringify({ state, version: 1 })), data);
  await page.reload();
  await expect(page.getByRole('region', { name: 'Valuation corrections' }).getByText('Duplicate balance removed')).toBeVisible();
  await page.getByRole('button', { name: 'Change breakdown', exact: true }).click();
  for (const label of ['Prices and FX', 'Manual values', 'Balances', 'Corrections', 'Unattributed']) {
    await expect(page.getByLabel('Change categories').getByText(label, { exact: true })).toBeVisible();
  }
  const chart = page.locator('.chart-panel.hero');
  await expect(chart.locator('canvas').first()).toBeVisible();
  await chart.screenshot({ path: testInfo.outputPath('overview-change-breakdown.png'), animations: 'disabled' });
  await page.getByRole('button', { name: 'Value', exact: true }).click();
  await expect(page.getByLabel('Change categories')).toHaveCount(0);
});
