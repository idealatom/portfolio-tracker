import { expect, test } from '@playwright/test';
import { newPosition } from '../../src/lib/domain/records.ts';
import type { Account, PortfolioData } from '../../src/lib/domain/types.ts';

test('disables reminders for a fixed price without renewing the confirmation', async ({ page }, testInfo) => {
  const ownerId = '00000000-0000-4000-8000-000000000001';
  const accountId = '00000000-0000-4000-8000-000000000002';
  const now = new Date().toISOString();
  const confirmed = new Date(Date.now() - 100 * 86400000).toISOString();
  const account: Account = {
    id: accountId, ownerId, name: 'Property', kind: 'other', address: null, valuationMode: 'detailed', source: 'manual',
    totalValueUsd: null, totalObservedAt: null, observationId: null, detailComplete: false, stale: false, archived: false, version: 1
  };
  const position = newPosition({
    id: '00000000-0000-4000-8000-000000000003', ownerId, accountId, name: 'Classic car', assetType: 'other',
    quantity: '1', currency: 'EUR', manualUnitPrice: '4000', valuationMode: 'manual_price', observedAt: confirmed, priceObservedAt: confirmed
  });
  const state: PortfolioData = {
    accounts: [account], positions: [position], instruments: [], observations: [], snapshots: [],
    quotes: [{ id: 'eur', instrumentId: null, currency: 'EUR', price: '1.1', kind: 'fx', source: 'Demo', observedAt: now, fetchedAt: now, dataDate: null, stale: false }],
    settings: { timezone: 'UTC', observationStartedAt: confirmed }
  };
  await page.goto('/');
  await page.evaluate(data => sessionStorage.setItem('portfolio-demo', JSON.stringify({ state: data, version: 1 })), state);
  await page.goto('/assets');
  const openCar = () => page.getByRole('button', { name: /Classic car/ }).filter({ visible: true }).click();
  await openCar();
  const car = page.getByRole('dialog', { name: 'Classic car' });
  await expect(car.getByText('Is this value still right?')).toBeVisible();
  await car.getByRole('button', { name: 'Edit position' }).click();
  const form = page.getByRole('dialog', { name: 'Edit asset' });
  const reminder = form.getByRole('combobox', { name: 'Price reminder' });
  await expect(reminder).toBeHidden();
  await form.getByText('More options').click();
  await expect(reminder.locator('option:checked')).toHaveText('Default · every 90 days');
  await reminder.selectOption('never');
  await page.screenshot({ path: testInfo.outputPath('price-reminder-setting.png') });
  await form.getByRole('button', { name: 'Save changes' }).click();
  await expect(form).toBeHidden();
  await page.reload();
  await openCar();
  await expect(car.getByText('Is this value still right?')).toHaveCount(0);
  await expect(car.getByText('€4,000.00')).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('fixed-price-details.png') });
  expect(await page.evaluate(() => JSON.parse(sessionStorage.getItem('portfolio-demo')!).state.positions[0])).toMatchObject({
    observedAt: confirmed, priceObservedAt: confirmed, priceReminder: 'never'
  });
  // A chosen reminder opens More options, so it shows when the form opens again.
  await car.getByRole('button', { name: 'Edit position' }).click();
  await expect(reminder).toHaveValue('never');
  await page.keyboard.press('Escape');
  await expect(form).toBeHidden();
  await page.goto('/');
  await expect(page.locator('.attention-panel')).toHaveCount(0);
});
