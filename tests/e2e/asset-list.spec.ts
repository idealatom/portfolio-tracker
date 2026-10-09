import { test, expect } from '@playwright/test';
import type { PortfolioData, Position } from '../../src/lib/domain/types.ts';

test.beforeEach(async ({ page }) => {
  const ownerId = '00000000-0000-4000-8000-000000000001';
  const accountId = '00000000-0000-4000-8000-000000000002';
  const now = new Date().toISOString();
  const data: PortfolioData = {
    accounts: [{ id: accountId, ownerId, name: 'Wallet', kind: 'evm', address: `0x${'1'.repeat(40)}`, valuationMode: 'account_total', source: 'debank', totalValueUsd: '150', totalObservedAt: now, observationId: 'observation', detailComplete: false, stale: false, archived: false, version: 1 }],
    positions: [], instruments: [], quotes: [], snapshots: [],
    observations: [{ id: 'observation', ownerId, accountId, positionId: null, source: 'debank', observedAt: now, fetchedAt: now, sourceAge: 'just now', parserVersion: 'fixture', totalValueUsd: '150', detailComplete: false, precision: 'rounded', roundingErrorUsd: '0.005' }],
    settings: { timezone: 'UTC', observationStartedAt: now }
  };
  const entries = [
    ['Alpha dust', '0.99', '1'], ['Zeta largest', '100', '8453'], ['Beta one dollar', '1', '1'],
    ['Gamma medium', '20', '42161'], ['Debt', '2', '1'], ['Unknown value', null, '8453']
  ] as const;
  data.positions = entries.map(([name, amount, chainId], i): Position => ({
    id: `00000000-0000-4000-8000-00000000001${i}`, ownerId, accountId, instrumentId: null, name, assetType: 'crypto', kind: 'defi', direction: name === 'Debt' ? 'liability' : 'asset', quantity: null,
    valuationMode: 'manual_total', currency: amount === null ? 'JPY' : 'USD', manualUnitPrice: null, manualTotalValue: amount ?? '1', chainId, protocol: 'Aave', pool: null,
    observedAt: now, priceObservedAt: now, observationId: 'observation', source: 'debank', stale: false, note: '', unlockAt: null, withdrawalRestriction: '', closed: false, version: 1,
    iconUrl: 'https://static.debank.com/image/project/logo/test.png'
  }));
  await page.route('https://static.debank.com/**', route => route.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24"><rect width="24" height="24" fill="teal"/></svg>' }));
  await page.goto('/assets');
  await page.evaluate((state) => sessionStorage.setItem('portfolio-demo', JSON.stringify({ state, version: 1 })), data);
  await page.reload();
});

test('sorts values numerically, toggles groups and hides dust without hiding debts or unknown values', async ({ page }) => {
  const names = page.locator('.asset-name-button:visible strong, .mobile-asset:visible .mobile-asset-name > strong');
  await expect(names).toHaveText(['Zeta largest', 'Gamma medium', 'Beta one dollar', 'Alpha dust', 'Debt', 'Unknown value']);
  await expect(page.locator('.asset-group, .mobile-asset-group')).toHaveCount(0);
  await page.getByRole('button', { name: 'Value: high to low', exact: true }).click();
  await expect(names).toHaveText(['Debt', 'Alpha dust', 'Beta one dollar', 'Gamma medium', 'Zeta largest', 'Unknown value']);
  await page.getByLabel('Hide values below $1', { exact: true }).check();
  await expect(names).toHaveText(['Debt', 'Beta one dollar', 'Gamma medium', 'Zeta largest', 'Unknown value']);
  await page.getByRole('combobox', { name: 'Group by', exact: true }).fill('account');
  await page.getByRole('option', { name: 'Account', exact: true }).click();
  await expect(page.locator('.asset-group:visible, .mobile-asset-group:visible')).toContainText('Wallet');
  await page.getByRole('combobox', { name: 'Group by', exact: true }).fill('no');
  await page.getByRole('option', { name: 'No grouping', exact: true }).click();
  await expect(page.locator('.asset-group, .mobile-asset-group')).toHaveCount(0);
  await expect(page.getByText('Already in account total', { exact: true }).filter({ visible: true }).first()).toBeVisible();
  await expect(page.getByText(/Approx\.|Breakdown only/)).toHaveCount(0);
});

test('combines network checkboxes and displays network and protocol icons', async ({ page }, testInfo) => {
  await page.getByRole('button', { name: /Networks/ }).click();
  await expect(page.getByRole('group', { name: 'Networks' }).getByRole('checkbox')).toHaveCount(3);
  await page.getByRole('checkbox', { name: 'Ethereum', exact: true }).check();
  await page.getByRole('checkbox', { name: 'Base', exact: true }).check();
  const names = page.locator('.asset-name-button:visible strong, .mobile-asset:visible .mobile-asset-name > strong');
  await expect(names).toHaveText(['Zeta largest', 'Beta one dollar', 'Alpha dust', 'Debt', 'Unknown value']);
  await expect(page.getByRole('checkbox', { name: 'Ethereum', exact: true })).toBeChecked();
  await expect(page.getByRole('checkbox', { name: 'Base', exact: true })).toBeChecked();
  await page.getByRole('button', { name: 'All networks', exact: true }).click();
  await expect(names).toHaveCount(6);
  await page.getByRole('button', { name: /Networks/ }).click();
  await expect(page.locator('.asset-icon img:visible').first()).toBeVisible();
  await expect(page.locator('.entity-icon img:visible').first()).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: testInfo.outputPath('asset-list.png'), fullPage: true });
});

test('searchable choices are alphabetical, keyboard accessible and restore the selected value on escape', async ({ page }) => {
  const type = page.getByRole('combobox', { name: 'Asset type', exact: true });
  await type.click();
  const labels = await page.getByRole('option').allTextContents();
  expect(labels.map(label => label.replace('✓', '').trim())).toEqual(['All types', 'Cash', 'Crypto', 'Deposits', 'Equities', 'Funds & ETFs', 'Other']);
  await type.fill('equ');
  await type.press('ArrowDown');
  await type.press('Enter');
  await expect(type).toHaveValue('Equities');
  await type.fill('no matches');
  await expect(page.getByText('No matching options')).toBeVisible();
  await type.press('Escape');
  await expect(type).toHaveValue('Equities');
  await page.goto('/settings');
  const timezone = page.getByRole('combobox', { name: 'Timezone', exact: true });
  await timezone.fill('Cairo');
  await page.getByRole('option', { name: 'Africa/Cairo', exact: true }).click();
  await expect(timezone).toHaveValue('Africa/Cairo');
  await page.getByRole('button', { name: 'Save timezone', exact: true }).click();
  await expect(page.getByText('Timezone saved.', { exact: true })).toBeVisible();
  await page.reload();
  await expect(timezone).toHaveValue('Africa/Cairo');
});

test('keeps one instrument group when private labels differ and sorts its positions by value', async ({ page }) => {
  await page.evaluate(() => {
    const saved = JSON.parse(sessionStorage.getItem('portfolio-demo')!);
    saved.state.positions = saved.state.positions.slice(0, 3).map((position: Position, i: number) => ({
      ...position, kind: 'standard', protocol: null, chainId: null,
      privateInstrument: { id: `private-${i}`, assetType: 'crypto', name: ['A alias', 'M other', 'Z alias'][i], symbol: ['A', 'M', 'Z'][i], currency: 'USD', quoteUnitFactor: '1', provider: 'coingecko', providerId: i === 1 ? 'ethereum' : 'bitcoin', exchange: null, isin: null, chainId: null, contractAddress: null, native: false, iconUrl: null }
    }));
    sessionStorage.setItem('portfolio-demo', JSON.stringify(saved));
  });
  await page.reload();
  await page.getByRole('combobox', { name: 'Group by', exact: true }).fill('instrument');
  await page.getByRole('option', { name: 'Instrument', exact: true }).click();
  await expect(page.locator('.asset-group:visible, .mobile-asset-group:visible')).toHaveCount(2);
  const names = await page.locator('.asset-name-button:visible strong, .mobile-asset:visible .mobile-asset-name > strong').allTextContents();
  expect(names.indexOf('Alpha dust')).toBe(names.indexOf('Beta one dollar') + 1);
});
