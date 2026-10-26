import { test, expect, type Page } from '@playwright/test';
import { openAssetFilters } from './filters';

const errors = new WeakMap<Page, string[]>();
test.beforeEach(({ page }) => {
  const messages: string[] = [];
  errors.set(page, messages);
  page.on('pageerror', (error) => messages.push(error.message));
});
test.afterEach(({ page }) => { expect(errors.get(page)).toEqual([]); });

test('currency autocomplete shows flags, selects a currency and resets to USD', async ({ page }, testInfo) => {
  await addAccount(page);
  await page.goto('/assets');
  await page.getByRole('button', { name: 'Add asset', exact: false }).first().click();
  const currency = page.getByRole('combobox', { name: 'Currency', exact: true });
  await currency.fill('EUR');
  const euro = page.getByRole('option', { name: /^EUR ·/ });
  await expect(euro.locator('.fi-eu')).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('currency-dropdown.png'), fullPage: true });
  await euro.click();
  await expect(currency).toHaveValue(/^EUR ·/);
  await expect(currency.locator('..').locator('.fi-eu')).toBeVisible();
  await page.getByRole('button', { name: 'Reset currency', exact: true }).click();
  await expect(currency).toHaveValue(/^USD ·/);
  await expect(currency.locator('..').locator('.fi-us')).toBeVisible();
});

async function addAccount(page: Page, name = 'Everyday bank') {
  await page.goto('/accounts');
  await page.getByRole('button', { name: 'Add account', exact: false }).first().click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Account name', { exact: true }).fill(name);
  await dialog.getByRole('button', { name: 'Add account', exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole('button', { name, exact: true })).toBeVisible();
}

async function addCash(page: Page, name: string, amount: string, currency = 'USD') {
  await page.goto('/assets');
  await page.getByRole('button', { name: 'Add asset', exact: false }).first().click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Asset name', { exact: true }).fill(name);
  await dialog.getByLabel('Currency', { exact: true }).fill(currency);
  await page.getByRole('option', { name: new RegExp(`^${currency} ·`) }).click();
  await dialog.getByLabel('Confirmed balance', { exact: false }).fill(amount);
  await dialog.getByRole('button', { name: 'Add asset', exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByText(name, { exact: true }).filter({ visible: true }).first()).toBeVisible();
}

test('empty overview leads directly to the first account', async ({ page }, testInfo) => {
  await page.goto('/');
  await expect(page.getByText('Complete valuation', { exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: 'Add your first account', exact: true }).click();
  await expect(page.getByRole('dialog', { name: 'Add account' })).toBeVisible();
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  await page.screenshot({ path: testInfo.outputPath('empty-overview.png'), fullPage: true });
  await page.getByRole('button', { name: 'Add your first account', exact: true }).click();
  await page.getByLabel('Account name', { exact: true }).fill('First bank');
  await page.getByRole('dialog').getByRole('button', { name: 'Add account', exact: true }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await page.reload();
  await page.getByRole('button', { name: 'Add your first asset', exact: true }).click();
  await expect(page.getByRole('dialog', { name: 'Add asset' })).toBeVisible();
});

test('history explains an empty date range and recovers from reversed dates', async ({ page }) => {
  await addAccount(page);
  await addCash(page, 'History reserve', '100');
  await page.goto('/history');
  await page.getByRole('button', { name: 'Custom', exact: true }).click();
  await page.getByLabel('From (UTC)', { exact: true }).fill('2000-01-02');
  await page.getByLabel('To (UTC)', { exact: true }).fill('2000-01-01');
  await expect(page.getByRole('alert')).toContainText('End date must be on or after the start date.');
  await page.getByLabel('To (UTC)', { exact: true }).fill('2000-01-03');
  await expect(page.getByText('No observations in this range', { exact: true })).toBeVisible();
  await expect(page.getByText('Your history starts here', { exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: 'ALL', exact: true }).click();
  await page.getByText('View saved values', { exact: true }).click();
  await expect(page.getByRole('table')).toContainText('$100.00');
});

test('manual balance is saved, survives reload, and appears in immutable history', async ({ page }, testInfo) => {
  await addAccount(page);
  await addCash(page, 'Checking balance', '1234.56');
  await page.goto('/');
  await expect(page.getByText('$1,234.56', { exact: true }).first()).toBeVisible();
  await page.reload();
  await expect(page.getByText('$1,234.56', { exact: true }).first()).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('overview.png'), fullPage: true });
  await page.goto('/history');
  await page.getByText('View saved values', { exact: true }).click();
  await expect(page.getByRole('table')).toContainText('$1,234.56');
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});

test('a supported currency without an FX observation keeps the quantity and shows partial value', async ({ page }) => {
  await addAccount(page);
  await addCash(page, 'Yen reserve', '100000', 'JPY');
  await page.goto('/');
  await expect(page.getByText(/Partial/i).first()).toBeVisible();
  await page.goto('/assets');
  await expect(page.getByText('Yen reserve', { exact: true }).filter({ visible: true }).first()).toBeVisible();
});

test('offline mutation does not falsely report a successful save', async ({ page, context }) => {
  await addAccount(page);
  await page.goto('/assets');
  await page.getByRole('button', { name: 'Add asset', exact: false }).first().click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Asset name', { exact: true }).fill('Unsaved balance');
  await dialog.getByLabel('Confirmed balance', { exact: false }).fill('12');
  await context.setOffline(true);
  await expect(dialog.getByRole('button', { name: 'Add asset', exact: true })).toBeDisabled();
  await expect(dialog).toBeVisible();
  await expect(dialog.getByText(/You’re offline/)).toBeVisible();
  await context.setOffline(false);
});

test('export is downloadable and JSON replacement of a populated portfolio is blocked', async ({ page }) => {
  await addAccount(page);
  await addCash(page, 'Available cash', '100');
  await page.goto('/settings');
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download JSON', exact: true }).click();
  const file = await download;
  const filePath = await file.path();
  expect(filePath).toBeTruthy();
  await page.getByLabel('JSON backup or CSV positions').setInputFiles(filePath!);
  await page.getByRole('button', { name: 'Preview import', exact: true }).click();
  await expect(page.getByText(/Replacing a nonempty portfolio requires/).first()).toBeVisible();
  await expect(page.getByRole('button', { name: 'Confirm import', exact: true })).toHaveCount(0);
});

test('editing and closing a balance preserves its recorded history', async ({ page }) => {
  await addAccount(page);
  await addCash(page, 'Emergency fund', '100');
  await page.getByText('Emergency fund', { exact: true }).filter({ visible: true }).first().click();
  let dialog = page.getByRole('dialog');
  await dialog.getByRole('button', { name: 'Edit position', exact: true }).click();
  await dialog.getByLabel('Confirmed balance', { exact: false }).fill('250');
  await dialog.getByRole('button', { name: 'Save changes', exact: true }).click();
  await expect(dialog).toBeHidden();
  await page.getByText('Emergency fund', { exact: true }).filter({ visible: true }).first().click();
  dialog = page.getByRole('dialog');
  await expect(dialog.getByText('$250.00', { exact: true }).first()).toBeVisible();
  await dialog.getByRole('button', { name: 'Close position', exact: true }).click();
  await dialog.getByRole('button', { name: 'Confirm close', exact: true }).click();
  await expect(dialog).toBeHidden();
  await openAssetFilters(page);
  await page.getByLabel('Include closed positions').check();
  await openAssetFilters(page);
  await page.getByLabel('Hide values below $1', { exact: true }).uncheck();
  await expect(page.getByText('Emergency fund', { exact: true }).filter({ visible: true }).first()).toBeVisible();
  await page.goto('/history');
  await page.getByText('View saved values', { exact: true }).click();
  await expect(page.getByRole('table')).toContainText('$100.00');
  await expect(page.getByRole('table')).toContainText('$250.00');
  await expect(page.getByRole('table')).toContainText('$0.00');
});

test('JSON backup restores into a separate empty browser session', async ({ page, context }) => {
  await addAccount(page, 'Backup bank');
  await addCash(page, 'Backup reserve', '987.65');
  await page.goto('/settings');
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download JSON', exact: true }).click();
  const path = await (await download).path();
  const fresh = await context.newPage();
  await fresh.goto('/settings');
  await fresh.getByLabel('JSON backup or CSV positions').setInputFiles(path!);
  await fresh.getByRole('button', { name: 'Preview import', exact: true }).click();
  await fresh.getByLabel('I reviewed this preview and confirm importing this data into my portfolio.').check();
  await fresh.getByRole('button', { name: 'Confirm import', exact: true }).click();
  await expect(fresh.getByText('Import completed.', { exact: true })).toBeVisible();
  await fresh.goto('/');
  await expect(fresh.getByText('$987.65', { exact: true }).first()).toBeVisible();
  await fresh.goto('/history');
  await fresh.getByText('View saved values', { exact: true }).click();
  await expect(fresh.getByRole('table')).toContainText('$987.65');
});

test('CSV duplicate preview requires selecting rows and appends only selected positions', async ({ page }, testInfo) => {
  await addAccount(page);
  await addCash(page, 'Cash for CSV', '50');
  await page.goto('/settings');
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download CSV', exact: true }).click();
  const file = await download;
  const csvPath = testInfo.outputPath(file.suggestedFilename());
  await file.saveAs(csvPath);
  await page.getByLabel('JSON backup or CSV positions').setInputFiles(csvPath);
  await page.getByRole('button', { name: 'Preview import', exact: true }).click();
  await expect(page.getByText('Potential duplicate', { exact: true })).toBeVisible();
  const choice = page.getByRole('checkbox', { name: 'Import Cash for CSV', exact: true });
  await expect(choice).not.toBeChecked();
  await choice.check();
  await page.getByLabel('I reviewed this preview and confirm importing this data into my portfolio.').check();
  await page.getByRole('button', { name: 'Confirm import', exact: true }).click();
  await expect(page.getByText('Import completed.', { exact: true })).toBeVisible();
  await page.goto('/');
  await expect(page.getByText('$100.00', { exact: true }).first()).toBeVisible();
});

test('canceling a DeFi breakdown edit does not alter the saved position', async ({ page }) => {
  await addAccount(page);
  await page.goto('/assets');
  await page.getByRole('button', { name: 'Add asset', exact: false }).first().click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('combobox', { name: 'Asset type', exact: true }).fill('DeFi');
  await page.getByRole('option', { name: 'DeFi position', exact: true }).click();
  await dialog.getByLabel('Asset name', { exact: true }).fill('Lending position');
  await dialog.getByLabel('Total value (USD)', { exact: false }).fill('70');
  await dialog.getByLabel('Protocol', { exact: true }).fill('Aave');
  await dialog.getByText('Optional USD breakdown', { exact: true }).click();
  await dialog.getByLabel('Supply (USD)', { exact: true }).fill('100');
  await dialog.getByLabel('Debt (USD)', { exact: true }).fill('30');
  await dialog.getByRole('button', { name: 'Add asset', exact: true }).click();
  await expect(dialog).toBeHidden();
  await page.getByText('Lending position', { exact: true }).filter({ visible: true }).first().click();
  await dialog.getByRole('button', { name: 'Edit position', exact: true }).click();
  await dialog.getByText('Optional USD breakdown', { exact: true }).click();
  await dialog.getByLabel('Supply (USD)', { exact: true }).fill('999');
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
  await page.getByText('Lending position', { exact: true }).filter({ visible: true }).first().click();
  await expect(dialog.getByText('$100.00', { exact: true })).toBeVisible();
  await expect(dialog.getByText('$999.00', { exact: true })).toHaveCount(0);
});

test('archiving and restoring an account changes only the current composition', async ({ page }) => {
  await addAccount(page);
  await addCash(page, 'Archive reserve', '500');
  await page.goto('/accounts');
  await page.getByRole('button', { name: 'Details for Everyday bank', exact: true }).click();
  await page.getByRole('button', { name: 'Archive', exact: true }).click();
  await page.getByRole('button', { name: 'Confirm archive', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Everyday bank', exact: true })).toHaveCount(0);
  await page.goto('/');
  await expect(page.getByText('$0.00', { exact: true }).first()).toBeVisible();
  await page.goto('/accounts');
  await page.getByLabel('Show archived accounts').check();
  await page.getByRole('button', { name: 'Details for Everyday bank', exact: true }).click();
  await page.getByRole('button', { name: 'Restore', exact: true }).click();
  await page.getByRole('button', { name: 'Confirm restore', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Archive', exact: true })).toBeVisible();
  await page.goto('/');
  await expect(page.getByText('$500.00', { exact: true }).first()).toBeVisible();
  await page.goto('/history');
  await expect(page.getByText('Portfolio composition changed. Percentage change is not comparable.')).toBeVisible();
});

test('a manually valued ERC-20 keeps its full contract and network identity', async ({ page }) => {
  await addAccount(page);
  await page.goto('/assets');
  await page.getByRole('button', { name: 'Add asset', exact: false }).first().click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('combobox', { name: 'Asset type', exact: true }).fill('Crypto');
  await page.getByRole('option', { name: 'Crypto', exact: true }).click();
  await dialog.getByLabel('Asset name', { exact: true }).fill('Test stablecoin');
  await dialog.getByRole('combobox', { name: 'Instrument identity', exact: true }).fill('ERC-20');
  await page.getByRole('option', { name: 'ERC-20 token — network & contract', exact: true }).click();
  await dialog.getByLabel('Symbol', { exact: true }).fill('USDT');
  await dialog.getByLabel('Network / chain ID', { exact: true }).fill('1');
  await dialog.getByLabel('Full contract address', { exact: true }).fill('0x1111111111111111111111111111111111111111');
  const contractLink = dialog.getByRole('link', { name: '0x1111111111111111111111111111111111111111', exact: true });
  await expect(contractLink).toHaveAttribute('href', 'https://etherscan.io/token/0x1111111111111111111111111111111111111111');
  await dialog.getByLabel('Network / chain ID', { exact: true }).fill('250');
  await expect(contractLink).toHaveAttribute('href', 'https://explorer.fantom.network/assets/0x1111111111111111111111111111111111111111');
  await dialog.getByLabel('Network / chain ID', { exact: true }).fill('1');
  await expect(dialog.getByRole('button', { name: 'Copy contract address', exact: true })).toBeVisible();
  await page.evaluate(() => Object.defineProperty(navigator.clipboard, 'writeText', { configurable: true, value: async () => {} }));
  await dialog.getByRole('button', { name: 'Copy contract address', exact: true }).click();
  await expect(dialog.getByRole('button', { name: 'Address copied', exact: true })).toBeVisible();
  await dialog.getByLabel('Full contract address', { exact: true }).fill('0x2222222222222222222222222222222222222222');
  await expect(dialog.getByRole('button', { name: 'Copy contract address', exact: true })).toBeVisible();
  await dialog.getByLabel('Full contract address', { exact: true }).fill('0x1111111111111111111111111111111111111111');
  await dialog.getByLabel('Confirmed quantity', { exact: true }).fill('1000');
  await dialog.getByLabel('Unit price (USD)', { exact: true }).fill('0.97');
  await dialog.getByRole('button', { name: 'Add asset', exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByText('Ethereum', { exact: false }).filter({ visible: true }).first()).toBeVisible();
  await page.getByText('Test stablecoin', { exact: true }).filter({ visible: true }).first().click();
  await expect(dialog.getByText('0x1111111111111111111111111111111111111111', { exact: true })).toBeVisible();
  await expect(dialog.getByText('$970.00', { exact: true }).first()).toBeVisible();
});

test('required-field validation remains English regardless of browser locale', async ({ page }) => {
  await page.goto('/accounts');
  await page.getByRole('button', { name: 'Add account', exact: false }).first().click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('button', { name: 'Add account', exact: true }).click();
  const name = dialog.getByLabel('Account name', { exact: true });
  expect(await name.evaluate((field: HTMLInputElement) => field.validationMessage)).toBe('This field is required.');
  await name.fill('Valid account');
  await dialog.getByRole('button', { name: 'Add account', exact: true }).click();
  await expect(dialog).toBeHidden();
});
