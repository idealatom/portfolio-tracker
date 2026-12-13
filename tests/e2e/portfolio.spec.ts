import { test, expect, type Page } from '@playwright/test';
import { createSnapshot } from '../../src/lib/domain/history.ts';
import type { PortfolioData, Position } from '../../src/lib/domain/types.ts';
import { openAssetFilters } from './filters';
import { checkAccountAction, chooseAccountAction } from './account-actions';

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

/** Saved portfolio totals in the demo history, oldest first. */
const savedValues = (page: Page) => page.evaluate(() => JSON.parse(sessionStorage.getItem('portfolio-demo')!).state.snapshots.map((snapshot: { valueUsd: string }) => Number(snapshot.valueUsd)));

async function addCash(page: Page, name: string, amount: string, currency = 'USD', account?: string) {
  await page.goto('/assets');
  await page.getByRole('button', { name: 'Add asset', exact: false }).first().click();
  const dialog = page.getByRole('dialog');
  if (account) {
    await dialog.getByRole('combobox', { name: 'Account', exact: true }).fill(account);
    await page.getByRole('option', { name: account, exact: true }).click();
  }
  await dialog.getByLabel('Asset name', { exact: true }).fill(name);
  await dialog.getByLabel('Currency', { exact: true }).fill(currency);
  await page.getByRole('option', { name: new RegExp(`^${currency} ·`) }).click();
  await dialog.getByLabel('Balance', { exact: false }).fill(amount);
  await dialog.getByRole('button', { name: 'Add asset', exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByText(name, { exact: true }).filter({ visible: true }).first()).toBeVisible();
}

test('a position inherits its account jurisdiction until it is overridden', async ({ page }, testInfo) => {
  await page.goto('/accounts');
  await page.getByRole('button', { name: 'Add account', exact: false }).first().click();
  const accountDialog = page.getByRole('dialog', { name: 'Add account' });
  await accountDialog.getByLabel('Account name').fill('Household');
  const jurisdiction = accountDialog.getByRole('combobox', { name: 'Jurisdiction', exact: true });
  await expect(jurisdiction).toHaveValue('Unspecified');
  await jurisdiction.fill('France');
  await page.getByRole('option', { name: 'France', exact: true }).click();
  await page.screenshot({ path: testInfo.outputPath('account-jurisdiction.png') });
  await accountDialog.getByRole('button', { name: 'Add account', exact: true }).click();
  await expect(accountDialog).toBeHidden();
  await addCash(page, 'Reserve', '100', 'USD', 'Household');
  const reserve = page.getByText('Reserve', { exact: true }).filter({ visible: true });
  // Inherited from the account before any override.
  await page.goto('/assets?jurisdiction=FR');
  await expect(reserve).toBeVisible();
  await reserve.click();
  await page.getByRole('button', { name: 'Edit position' }).click();
  const editor = page.getByRole('dialog', { name: 'Edit asset' });
  const positionJurisdiction = editor.getByRole('combobox', { name: 'Jurisdiction', exact: true });
  await expect(positionJurisdiction).toHaveValue('From account · France');
  await positionJurisdiction.fill('Cyprus');
  await page.getByRole('option', { name: 'Cyprus', exact: true }).click();
  await editor.getByRole('button', { name: 'Save changes' }).click();
  await expect(editor).toBeHidden();
  await page.goto('/assets?jurisdiction=FR');
  await expect(page.getByRole('heading', { name: 'No matching assets' })).toBeVisible();
  await expect(reserve).toHaveCount(0);
  await page.goto('/assets?jurisdiction=CY');
  await expect(reserve).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('asset-jurisdiction.png') });
  await page.goto('/');
  const panel = page.locator('.allocation-panel').filter({ has: page.getByRole('heading', { name: 'By jurisdiction' }) });
  await expect(panel.getByText('Cyprus', { exact: true })).toBeVisible();
  await expect(panel.locator('.fi-cy')).toBeVisible();
});

test('starts a custom crypto asset from a single class filter with a valid identity', async ({ page }) => {
  await addAccount(page);
  await page.goto('/assets?class=crypto');
  await page.getByRole('button', { name: 'Add asset', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Add asset' });
  await expect(dialog.getByRole('radio', { name: 'Crypto', exact: true })).toBeChecked();
  await dialog.getByRole('combobox', { name: 'Coin', exact: true }).fill('Other token');
  await page.getByRole('option', { name: 'Other token — enter details' }).click();
  await expect(dialog.getByRole('combobox', { name: 'Instrument identity' })).toHaveValue('Crypto provider ID');
  await dialog.getByLabel('Asset name').fill('Custom crypto');
  await dialog.getByLabel('Symbol').fill('XYZ');
  await dialog.getByLabel('Exact CoinGecko ID').fill('test-token');
  await dialog.getByLabel('Quantity').fill('2');
  await dialog.getByLabel('Unit price (USD)').fill('3');
  await dialog.getByRole('button', { name: 'Add asset', exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole('button', { name: /^Custom crypto/ }).filter({ visible: true })).toBeVisible();
});

test('metadata edits preserve balance freshness while amount changes and explicit confirmation update it', async ({ page }) => {
  await addAccount(page);
  await addCash(page, 'Old reserve', '100');
  await page.evaluate(() => {
    const saved = JSON.parse(sessionStorage.getItem('portfolio-demo')!);
    Object.assign(saved.state.positions[0], { observedAt: '2020-01-02T03:04:05.678Z', priceObservedAt: '2020-01-01T01:02:03.456Z', stale: true });
    sessionStorage.setItem('portfolio-demo', JSON.stringify(saved));
  });
  await page.reload();
  await page.getByText('Old reserve', { exact: true }).filter({ visible: true }).first().click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('button', { name: 'Edit position', exact: true }).click();
  await dialog.getByLabel('Asset name', { exact: true }).fill('Renamed reserve');
  await dialog.locator('summary').filter({ hasText: 'More options' }).click();
  await dialog.getByLabel('Note', { exact: true }).fill('Metadata only');
  await dialog.getByRole('button', { name: 'Save changes', exact: true }).click();
  await expect(dialog).toBeHidden();
  expect(await page.evaluate(() => JSON.parse(sessionStorage.getItem('portfolio-demo')!).state.positions[0])).toMatchObject({ observedAt: '2020-01-02T03:04:05.678Z', priceObservedAt: '2020-01-01T01:02:03.456Z', stale: true });
  await page.getByText('Renamed reserve', { exact: true }).filter({ visible: true }).first().click();
  await dialog.getByRole('button', { name: 'Confirm unchanged', exact: true }).click();
  await expect(dialog).toBeHidden();
  const confirmed = await page.evaluate(() => JSON.parse(sessionStorage.getItem('portfolio-demo')!).state.positions[0]);
  expect(Date.parse(confirmed.observedAt)).toBeGreaterThan(Date.now() - 60_000);
  expect(confirmed.stale).toBe(false);
  await page.getByText('Renamed reserve', { exact: true }).filter({ visible: true }).first().click();
  await dialog.getByRole('button', { name: 'Edit position', exact: true }).click();
  await dialog.getByLabel('Balance', { exact: false }).fill('250');
  // A changed amount resets the confirmation day to today; an explicit earlier day still wins.
  await expect(dialog.getByLabel('Checked on', { exact: false })).toHaveValue(await page.evaluate(() => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; }));
  await dialog.getByLabel('Checked on', { exact: false }).fill('2021-02-03');
  await dialog.getByRole('button', { name: 'Save changes', exact: true }).click();
  await expect(dialog).toBeHidden();
  const edited = await page.evaluate(() => { const position = JSON.parse(sessionStorage.getItem('portfolio-demo')!).state.positions[0]; const d = new Date(position.observedAt); return { quantity: position.quantity, day: `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}` }; });
  expect(edited).toEqual({ quantity: '250', day: '2021-02-03' });
});

for (const quoteDate of ['2020-01-01T01:02:03.456Z', null]) test(`changing quantity preserves ${quoteDate ? 'an explicit' : 'an implicit'} manual quote date until its price is updated`, async ({ page }) => {
  await addAccount(page);
  await addCash(page, 'Manual investment', '5');
  await page.evaluate(quoteDate => {
    const saved = JSON.parse(sessionStorage.getItem('portfolio-demo')!);
    Object.assign(saved.state.positions[0], { assetType: 'other', valuationMode: 'manual_price', manualUnitPrice: '2', observedAt: '2020-01-02T03:04:05.678Z', priceObservedAt: quoteDate, stale: true });
    sessionStorage.setItem('portfolio-demo', JSON.stringify(saved));
  }, quoteDate);
  await page.reload();
  await page.getByText('Manual investment', { exact: true }).filter({ visible: true }).first().click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('button', { name: 'Edit position', exact: true }).click();
  await dialog.getByLabel('Quantity', { exact: true }).fill('10');
  await dialog.getByRole('button', { name: 'Save changes', exact: true }).click();
  await expect(dialog).toBeHidden();
  const quantityUpdate = await page.evaluate(() => JSON.parse(sessionStorage.getItem('portfolio-demo')!).state.positions[0]);
  expect(Date.parse(quantityUpdate.observedAt)).toBeGreaterThan(Date.now() - 60_000);
  expect(quantityUpdate.priceObservedAt).toBe(quoteDate ?? '2020-01-02T03:04:05.678Z');
  await page.getByText('Manual investment', { exact: true }).filter({ visible: true }).first().click();
  await dialog.getByRole('button', { name: 'Edit position', exact: true }).click();
  await dialog.getByLabel('Unit price (USD)', { exact: true }).fill('3');
  await dialog.getByRole('button', { name: 'Save changes', exact: true }).click();
  await expect(dialog).toBeHidden();
  const priceUpdate = await page.evaluate(() => JSON.parse(sessionStorage.getItem('portfolio-demo')!).state.positions[0]);
  expect(priceUpdate.manualUnitPrice).toBe('3');
  expect(Date.parse(priceUpdate.priceObservedAt)).toBeGreaterThan(Date.now() - 60_000);
});

test('changed account and asset forms ask in the app before dropping a draft, on dismissal and navigation', async ({ page }) => {
  await page.goto('/accounts');
  await page.getByRole('button', { name: 'Add account', exact: false }).first().click();
  // Picking a type alone is not a draft, so the form closes at once.
  await page.getByRole('dialog').getByRole('radio', { name: 'Exchange' }).check();
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  // A browser may suppress its own confirm, which would leave the form impossible to close, so the app asks itself.
  page.on('dialog', dialog => { throw new Error(`Unexpected native dialog: ${dialog.message()}`); });
  const ask = page.getByRole('dialog', { name: 'Discard changes?' });
  await page.getByRole('button', { name: 'Add account', exact: false }).first().click();
  await page.getByLabel('Account name', { exact: true }).fill('Draft account');
  await page.getByLabel('Account name', { exact: true }).press('Escape');
  await expect(ask.getByText('Unsaved changes will be lost.')).toBeVisible();
  await ask.getByRole('button', { name: 'Keep editing', exact: true }).click();
  await expect(ask).toBeHidden();
  await expect(page.getByLabel('Account name', { exact: true })).toHaveValue('Draft account');
  await page.getByRole('dialog', { name: 'Add account' }).getByRole('button', { name: 'Add account', exact: true }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await page.getByRole('link', { name: 'Assets', exact: true }).click();
  await page.getByRole('button', { name: 'Add asset', exact: false }).first().click();
  await page.getByLabel('Asset name', { exact: true }).fill('Unfinished reserve');
  await page.getByLabel('Balance', { exact: false }).fill('125');
  await page.getByRole('button', { name: 'Close dialog', exact: true }).click();
  await ask.getByRole('button', { name: 'Keep editing', exact: true }).click();
  await expect(page.getByLabel('Asset name', { exact: true })).toHaveValue('Unfinished reserve');
  await expect(page.getByLabel('Balance', { exact: false })).toHaveValue('125');
  // Going back waits for the answer too.
  await page.goBack();
  await expect(ask).toBeVisible();
  await ask.getByRole('button', { name: 'Keep editing', exact: true }).click();
  await expect(page.getByRole('dialog', { name: 'Add asset', exact: true })).toBeVisible();
  await expect(page).toHaveURL(/\/assets$/);
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  await ask.getByRole('button', { name: 'Discard', exact: true }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await page.getByRole('button', { name: 'Add asset', exact: false }).first().click();
  await expect(page.getByLabel('Asset name', { exact: true })).toHaveValue('');
});

test('a click on the backdrop closes a dialog, and its title and close button stay in view while it scrolls', async ({ page }) => {
  await page.goto('/accounts');
  const form = page.getByRole('dialog', { name: 'Add account' });
  const backdrop = () => page.mouse.click(4, 4);
  await page.getByRole('button', { name: 'Add account', exact: false }).first().click();
  await backdrop();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  // A draft asks first, and the question's own backdrop keeps editing.
  await page.getByRole('button', { name: 'Add account', exact: false }).first().click();
  const name = form.getByLabel('Account name', { exact: true });
  await name.fill('Draft account');
  await backdrop();
  const ask = page.getByRole('dialog', { name: 'Discard changes?' });
  await expect(ask).toBeVisible();
  await backdrop();
  await expect(ask).toBeHidden();
  await expect(name).toHaveValue('Draft account');
  // Selecting text by dragging out of a field ends on the backdrop and keeps the dialog open.
  const field = (await name.boundingBox())!;
  await page.mouse.move(field.x + field.width - 4, field.y + field.height / 2);
  await page.mouse.down();
  await page.mouse.move(4, 4, { steps: 4 });
  await page.mouse.up();
  await expect(ask).toBeHidden();
  await expect(form).toBeVisible();
  // A short window makes the form scroll; the header stays put above the scrolled body.
  await page.setViewportSize({ width: page.viewportSize()!.width, height: 420 });
  const body = form.locator('.dialog-body');
  const close = form.getByRole('button', { name: 'Close dialog', exact: true });
  const before = (await close.boundingBox())!;
  await body.evaluate((element) => { element.scrollTop = element.scrollHeight; });
  await expect.poll(() => body.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
  expect(await close.boundingBox()).toEqual(before);
  await expect(close).toBeInViewport({ ratio: 1 });
  await expect(form.locator('.dialog-heading')).toHaveClass(/\bscrolled\b/);
});

test('list controls survive navigation and nested dialogs return to their source', async ({ page }) => {
  await addAccount(page);
  await addCash(page, 'Context reserve', '100');
  await page.getByRole('searchbox', { name: 'Search assets' }).fill('Context');
  await openAssetFilters(page);
  await page.getByRole('combobox', { name: 'Group by', exact: true }).fill('Account');
  await page.getByRole('option', { name: 'Account', exact: true }).click();
  await page.getByRole('link', { name: 'Accounts', exact: true }).click();
  await expect(page).toHaveURL(/\/accounts$/);
  await page.goBack();
  await expect(page.getByRole('searchbox', { name: 'Search assets' })).toHaveValue('Context');
  await openAssetFilters(page);
  await expect(page.getByRole('combobox', { name: 'Group by', exact: true })).toHaveValue('Account');
  await page.getByRole('link', { name: 'Accounts', exact: true }).click();
  await page.getByRole('button', { name: 'Everyday bank', exact: true }).click();
  await expect(page.getByRole('dialog').getByText('Account value', { exact: true })).toBeVisible();
  await page.getByRole('dialog').getByRole('searchbox', { name: 'Search assets' }).fill('reserve');
  await page.getByRole('dialog').getByText('Context reserve', { exact: true }).filter({ visible: true }).first().click();
  await expect(page.getByRole('dialog', { name: 'Context reserve', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Edit position', exact: true }).click();
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(page.getByRole('dialog', { name: 'Context reserve', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Close dialog', exact: true }).click();
  await expect(page.getByRole('dialog', { name: 'Everyday bank', exact: true })).toBeVisible();
  await expect(page.getByRole('dialog').getByRole('searchbox', { name: 'Search assets' })).toHaveValue('reserve');
});

test('decimal errors explain the accepted format beside the focused field and recover after correction', async ({ page }, testInfo) => {
  await addAccount(page);
  await page.goto('/assets');
  await page.getByRole('button', { name: 'Add asset', exact: false }).first().click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Asset name', { exact: true }).fill('Decimal reserve');
  const balance = dialog.getByLabel('Balance', { exact: false });
  await balance.fill('1,5');
  await dialog.getByRole('button', { name: 'Add asset', exact: true }).click();
  await expect(balance).toBeFocused();
  await expect(balance).toHaveAttribute('aria-invalid', 'true');
  await expect(balance.locator('..').getByRole('alert')).toContainText('1.50');
  await page.screenshot({ path: testInfo.outputPath('decimal-error.png'), fullPage: true });
  await balance.fill('1.50');
  await expect(balance).not.toHaveAttribute('aria-invalid', 'true');
  await dialog.getByRole('button', { name: 'Add asset', exact: true }).click();
  await expect(dialog).toBeHidden();
  expect(await page.evaluate(() => JSON.parse(sessionStorage.getItem('portfolio-demo')!).state.positions[0].quantity)).toBe('1.50');
});

test('optional decimal errors reveal collapsed fields and clear when their requirement is removed', async ({ page }) => {
  await addAccount(page);
  await page.goto('/assets');
  await page.getByRole('button', { name: 'Add asset', exact: false }).first().click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('radio', { name: 'Other', exact: true }).check();
  await dialog.getByLabel('Asset name', { exact: true }).fill('Optional commissions');
  await dialog.getByLabel('Quantity', { exact: true }).fill('1');
  await dialog.getByLabel('Unit price (USD)', { exact: true }).fill('100');
  const terms = dialog.locator('summary').filter({ hasText: 'More options' });
  await terms.click();
  await dialog.getByLabel('General commission (%)').fill('5');
  await terms.click();
  await dialog.getByRole('button', { name: 'Add asset', exact: true }).click();
  const entry = dialog.getByLabel('Entry price per unit');
  await expect(entry).toBeVisible();
  await expect(entry).toBeFocused();
  await expect(entry.locator('..').getByRole('alert')).toContainText('required');
  await dialog.getByLabel('General commission (%)').fill('');
  await expect(entry).not.toHaveAttribute('aria-invalid', 'true');
  await dialog.getByRole('button', { name: 'Add asset', exact: true }).click();
  await expect(dialog).toBeHidden();
});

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

test('history shows the selected value until the pointer leaves or the next tap outside', async ({ page }, testInfo) => {
  await addAccount(page);
  await addCash(page, 'History reserve', '100');
  await page.goto('/');
  const chart = page.locator('.chart-panel.hero');
  const canvas = chart.locator('canvas');
  const tip = chart.locator('.chart-tip');
  if (testInfo.project.use.hasTouch) await canvas.tap();
  else await canvas.hover();
  await expect(tip.locator('strong')).toBeVisible();
  if (testInfo.project.use.hasTouch) await chart.locator('.chart-value').tap();
  else await chart.locator('.chart-value').hover();
  await expect(tip).toBeHidden();
});

test('history explains an empty date range and recovers from reversed dates', async ({ page }) => {
  await addAccount(page);
  await addCash(page, 'History reserve', '100');
  await page.goto('/');
  await page.getByRole('button', { name: 'Custom', exact: true }).click();
  await page.getByLabel('From', { exact: true }).fill('2000-01-02');
  await page.getByLabel('To', { exact: true }).fill('2000-01-01');
  await expect(page.getByRole('alert')).toContainText('End date must be on or after the start date.');
  await page.getByLabel('To', { exact: true }).fill('2000-01-03');
  await expect(page.getByText('No observations in this range', { exact: true })).toBeVisible();
  await expect(page.getByText('No history yet', { exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: 'ALL', exact: true }).click();
  await expect(page.locator('.chart-empty')).toHaveCount(0);
});

test('keeps Overview actions compact, reports short history and opens the wallet sync controls', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 727, height: 897 });
  await page.clock.install({ time: new Date('2026-11-17T18:00:00Z') });
  const ownerId = '00000000-0000-4000-8000-000000000001';
  const accountId = '00000000-0000-4000-8000-000000000002';
  const observedAt = '2026-11-15T14:00:00Z';
  const position: Position = { id: 'demo-eth', ownerId, accountId, instrumentId: null, name: 'ETH', assetType: 'crypto',
    kind: 'standard', direction: 'asset', quantity: '1', valuationMode: 'manual_total', currency: 'USD',
    manualUnitPrice: null, manualTotalValue: '1200', chainId: '1', protocol: null, pool: null, observedAt, priceObservedAt: observedAt,
    observationId: 'wallet-sync', source: 'debank', stale: true, note: '', unlockAt: null, withdrawalRestriction: '', closed: false, version: 1 };
  const data: PortfolioData = {
    accounts: [{ id: accountId, ownerId, name: 'Demo wallet', kind: 'evm', address: `0x${'1'.repeat(40)}`, valuationMode: 'detailed',
      source: 'debank', totalValueUsd: '1500', totalObservedAt: observedAt, observationId: 'wallet-sync', detailComplete: true, stale: true, archived: false, version: 1 }],
    positions: [position, { ...position, id: 'demo-uni', name: 'UNI', manualTotalValue: '300' }],
    instruments: [], quotes: [], snapshots: [], settings: { timezone: 'UTC', observationStartedAt: observedAt },
    observations: [{ id: 'wallet-sync', ownerId, accountId, positionId: null, source: 'debank', observedAt, fetchedAt: observedAt,
      sourceAge: 'just now', parserVersion: 'demo', totalValueUsd: '1500', detailComplete: true }]
  };
  data.snapshots = [observedAt, '2026-11-17T17:00:00Z'].map((timestamp, index) =>
    createSnapshot(data, { id: `demo-${index}`, ownerId, timestamp, reason: 'refresh', idempotencyKey: `demo-${index}` }));
  await page.goto('/');
  await page.evaluate(state => sessionStorage.setItem('portfolio-demo', JSON.stringify({ state, version: 1 })), data);
  await page.reload();

  const heading = page.locator('.overview-heading');
  const refresh = heading.getByRole('button', { name: 'Refresh prices' });
  const add = heading.getByRole('button', { name: 'Add asset' });
  const buttonCoordinates = async () => {
    const left = (await refresh.boundingBox())!;
    const right = (await add.boundingBox())!;
    return [left.x, left.y, right.x, right.y];
  };
  const before = await buttonCoordinates();
  expect(before[1]).toBe(before[3]);
  expect(before[0]).toBeLessThan(before[2]);
  expect(before[1]).toBeGreaterThan((await heading.getByRole('heading').boundingBox())!.y);
  await refresh.click();
  await expect(refresh).toBeEnabled();
  expect(await buttonCoordinates()).toEqual(before);
  await page.getByRole('button', { name: 'Dismiss notification' }).click();

  const scope = page.getByRole('button', { name: 'Show chart scope options' });
  await scope.click();
  await expect(page.getByRole('option', { name: 'Net worth', exact: true })).toBeVisible();
  await page.keyboard.press('Escape');

  const chart = page.locator('.chart-panel.hero');
  await expect(chart.getByText(/since Nov 15/)).toBeVisible();
  await chart.getByRole('button', { name: '1D', exact: true }).click();
  await expect(chart.getByText(/First observation: Nov 17/)).toBeVisible();
  await chart.getByRole('button', { name: '30D', exact: true }).click();
  await expect(chart.getByText(/since Nov 15/)).toBeVisible();

  const review = page.locator('.attention-panel');
  await expect(review.getByText('Needs review · 2')).toBeVisible();
  await expect(review.getByRole('button', { name: 'Open wallet' })).toBeHidden();
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await expect(chart.locator('canvas').first()).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('overview-727.png'), animations: 'disabled' });
  await review.locator('summary').click();
  await expect(review.getByText('2 values need a fresh DeBank sync')).toBeVisible();
  await expect(review.getByRole('button', { name: 'Open wallet' })).toHaveCount(1);
  // The wallet's card opens over the overview, with its sync at hand.
  await review.getByRole('button', { name: 'Open wallet' }).click();
  const card = page.getByRole('dialog', { name: 'Demo wallet' });
  await checkAccountAction(card, 'Sync DeBank', action => expect(action).toBeVisible());
  await expect(page).toHaveURL(/\/$/);
  await page.keyboard.press('Escape');
  // An older link to the wallet's sync opens the card once and leaves a clean address.
  await page.goto(`/accounts?review=${accountId}`);
  await expect(card).toBeVisible();
  await expect(page).toHaveURL(/\/accounts$/);
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Account', exact: true }).filter({ visible: true }).first().click();
  await expect(page).toHaveURL(/sort=name/);
  await expect(card).toBeHidden();
});

test('names the period, not a date, when observations simply do not fall on the window start', async ({ page }) => {
  await page.clock.install({ time: new Date('2026-11-17T18:00:00Z') });
  const ownerId = '00000000-0000-4000-8000-000000000001';
  const accountId = '00000000-0000-4000-8000-000000000002';
  const now = Date.parse('2026-11-17T18:00:00Z');
  const position: Position = { id: 'cash', ownerId, accountId, instrumentId: null, name: 'Savings', assetType: 'cash',
    kind: 'standard', direction: 'asset', quantity: '1000', valuationMode: 'fx', currency: 'USD', manualUnitPrice: null, manualTotalValue: null,
    chainId: null, protocol: null, pool: null, observedAt: new Date(now).toISOString(), priceObservedAt: null, observationId: null, source: 'manual',
    stale: false, note: '', unlockAt: null, withdrawalRestriction: '', closed: false, version: 1 };
  const data: PortfolioData = {
    accounts: [{ id: accountId, ownerId, name: 'Bank', kind: 'bank', address: null, valuationMode: 'detailed', source: 'manual', totalValueUsd: null,
      totalObservedAt: null, observationId: null, detailComplete: false, stale: false, archived: false, version: 1 }],
    positions: [position], instruments: [], quotes: [], observations: [], snapshots: [],
    settings: { timezone: 'UTC', observationStartedAt: new Date(now - 60 * 86400000).toISOString() }
  };
  // One snapshot a day, a few hours off midnight: every preset window opens between two of them.
  data.snapshots = Array.from({ length: 60 }, (_, day) => {
    position.quantity = String(1000 + day * 10);
    const timestamp = new Date(now - (59 - day) * 86400000 - 5 * 3600000).toISOString();
    return createSnapshot(data, { id: `daily-${day}`, ownerId, timestamp, reason: 'daily', idempotencyKey: `daily-${day}` });
  });
  await page.goto('/');
  await page.evaluate(state => sessionStorage.setItem('portfolio-demo', JSON.stringify({ state, version: 1 })), data);
  await page.reload();

  const chart = page.locator('.chart-panel.hero');
  await expect(chart.locator('.chart-change')).toContainText('past 30 days');
  await chart.getByRole('button', { name: '7D', exact: true }).click();
  await expect(chart.locator('.chart-change')).toContainText('past 7 days');
  // History began 59 days ago, so the 90-day change starts at its first day, named without a time.
  await chart.getByRole('button', { name: '90D', exact: true }).click();
  await expect(chart.locator('.chart-change')).toContainText('since Sep 19, 2026');
  await expect(chart.locator('.chart-change')).not.toContainText('since Sep 19, 2026,');
});

test('the old History page opens the overview, whose chart can show one account', async ({ page }) => {
  await addAccount(page);
  await addAccount(page, 'Second bank');
  await addCash(page, 'Account reserve', '300', 'USD', 'Everyday bank');
  await addCash(page, 'Second reserve', '50', 'USD', 'Second bank');
  await page.goto('/history');
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByRole('link', { name: 'History' })).toHaveCount(0);
  await expect(page.locator('.chart-value')).toHaveText('$350');
  await page.getByRole('combobox', { name: 'Chart scope', exact: true }).click();
  await page.getByRole('option', { name: 'Second bank', exact: true }).click();
  await expect(page.locator('.chart-value')).toHaveText('$50');
  await expect(page.locator('.chart-empty')).toHaveCount(0);
  await page.getByRole('button', { name: 'Reset chart scope', exact: true }).click();
  await expect(page.locator('.chart-value')).toHaveText('$350');
});

test('manual balance is saved, survives reload, and appears in immutable history', async ({ page }, testInfo) => {
  await addAccount(page);
  await addCash(page, 'Checking balance', '1234.56');
  await page.goto('/');
  await expect(page.getByText('$1,234.56', { exact: true }).first()).toBeVisible();
  await page.reload();
  await expect(page.locator('.chart-value')).toHaveText('$1,235');
  await expect(page.getByText('$1,234.56', { exact: true }).first()).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('overview.png'), fullPage: true });
  expect(await savedValues(page)).toContain(1234.56);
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
  await dialog.getByLabel('Balance', { exact: false }).fill('12');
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
  await expect(page.getByText(/A backup can only be restored into an empty portfolio/).first()).toBeVisible();
  await expect(page.getByRole('button', { name: 'Confirm import', exact: true })).toHaveCount(0);
});

test('editing and closing a balance preserves its recorded history', async ({ page }) => {
  await addAccount(page);
  await addCash(page, 'Emergency fund', '100');
  await page.getByText('Emergency fund', { exact: true }).filter({ visible: true }).first().click();
  let dialog = page.getByRole('dialog');
  await dialog.getByRole('button', { name: 'Edit position', exact: true }).click();
  await dialog.getByLabel('Balance', { exact: false }).fill('250');
  await dialog.getByRole('button', { name: 'Save changes', exact: true }).click();
  await expect(dialog).toBeHidden();
  await page.getByText('Emergency fund', { exact: true }).filter({ visible: true }).first().click();
  dialog = page.getByRole('dialog');
  await expect(dialog.getByText('$250.00', { exact: true }).first()).toBeVisible();
  await dialog.getByRole('button', { name: 'Close position', exact: true }).click();
  // The confirmation opens over the asset, so name the dialog that asks.
  await page.getByRole('dialog', { name: 'Close this position?' }).getByRole('button', { name: 'Confirm close', exact: true }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await openAssetFilters(page);
  await page.getByLabel('Include closed positions').check();
  await openAssetFilters(page);
  await page.getByLabel('Hide values below $1', { exact: true }).uncheck();
  await expect(page.getByText('Emergency fund', { exact: true }).filter({ visible: true }).first()).toBeVisible();
  expect(await savedValues(page)).toEqual(expect.arrayContaining([100, 250, 0]));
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
  expect(await savedValues(fresh)).toContain(987.65);
});

test('a legacy backup previews and removes a moved holding’s obsolete balance link', async ({ page, context }) => {
  await addAccount(page, 'Backup bank');
  await addCash(page, 'Reserve', '987.65');
  const state = await page.evaluate(() => JSON.parse(sessionStorage.getItem('portfolio-demo')!).state);
  state.positions[0].observationId = '55555555-5555-4555-8555-555555555555';
  const backup = { schemaVersion: 1, exportedAt: new Date().toISOString(), ...state };
  const fresh = await context.newPage();
  await fresh.goto('/settings');
  await fresh.getByLabel('JSON backup or CSV positions').setInputFiles({
    name: 'legacy.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(backup))
  });
  await fresh.getByRole('button', { name: 'Preview import', exact: true }).click();
  await expect(fresh.getByText(/remove 1 outdated balance link/)).toBeVisible();
  await fresh.getByLabel('I reviewed this preview and confirm importing this data into my portfolio.').check();
  await fresh.getByRole('button', { name: 'Confirm import', exact: true }).click();
  await expect(fresh.getByText('Import completed.', { exact: true })).toBeVisible();
  expect(await fresh.evaluate(() => JSON.parse(sessionStorage.getItem('portfolio-demo')!).state.positions[0].observationId)).toBeNull();
  expect(await savedValues(fresh)).toContain(987.65);
});

test('replacing a file during preview requires previewing the newly selected file', async ({ page }) => {
  await page.goto('/settings');
  const picker = page.getByLabel('JSON backup or CSV positions');
  const preview = page.getByRole('button', { name: 'Preview import', exact: true });
  await picker.setInputFiles({ name: 'first.csv', mimeType: 'text/csv', buffer: Buffer.from('old_column') });
  await picker.evaluate(input => {
    const file = (input as HTMLInputElement).files![0];
    const read = file.text.bind(file);
    file.text = () => new Promise(resolve => window.addEventListener('finish-file-read', () => resolve(read()), { once: true }));
  });
  await preview.click();
  await expect(preview).toBeDisabled();
  await picker.setInputFiles({ name: 'second.csv', mimeType: 'text/csv', buffer: Buffer.from('new_column') });
  await page.evaluate(() => window.dispatchEvent(new Event('finish-file-read')));
  await expect(preview).toBeEnabled();
  await expect(page.getByRole('heading', { name: 'Import preview' })).toHaveCount(0);
  await preview.click();
  await expect(page.getByText(/Unknown column: new_column/)).toBeVisible();
  const timezone = page.getByRole('combobox', { name: 'Timezone for dates without an offset' });
  await timezone.fill('Bangkok');
  await page.getByRole('option', { name: /Asia\/Bangkok/ }).click();
  await expect(page.getByRole('heading', { name: 'Import preview' })).toHaveCount(0);
});

test('a legacy CSV requires selecting rows with unknown price units', async ({ page }, testInfo) => {
  await addAccount(page);
  await page.goto('/settings');
  const csv = 'account_name,account_kind,asset_type,asset_id,symbol,exchange,currency,quantity,valuation_mode,unit_price,total_value,direction,chain_id,contract_address,protocol,observed_at,note\nEveryday bank,bank,equity,,ABC,LSE,GBP,100,manual_price,200,,asset,,,,2026-10-01T00:00:00Z,';
  await page.getByLabel('JSON backup or CSV positions').setInputFiles({ name: 'old.csv', mimeType: 'text/csv', buffer: Buffer.from(csv) });
  await page.getByRole('button', { name: 'Preview import', exact: true }).click();
  const warning = page.getByText(/Price scale missing.*20000 GBP/);
  await expect(warning).toBeVisible();
  await expect(page.getByRole('checkbox', { name: 'Import ABC', exact: true })).not.toBeChecked();
  await warning.evaluate(element => element.scrollIntoView({ block: 'center' }));
  await page.screenshot({ path: testInfo.outputPath('csv-scale.png') });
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
  await dialog.getByRole('radio', { name: 'DeFi', exact: true }).check();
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
  await page.getByRole('dialog', { name: 'Discard changes?' }).getByRole('button', { name: 'Discard', exact: true }).click();
  await expect(page.getByRole('dialog', { name: 'Lending position', exact: true })).toBeVisible();
  await expect(dialog.getByText('$100.00', { exact: true })).toBeVisible();
  await expect(dialog.getByText('$999.00', { exact: true })).toHaveCount(0);
});

test('archiving and restoring an account changes only the current composition', async ({ page }) => {
  await addAccount(page);
  await addCash(page, 'Archive reserve', '500');
  await page.goto('/accounts');
  await page.getByRole('button', { name: 'Actions for Everyday bank', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Archive', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Everyday bank', exact: true })).toHaveCount(0);
  await page.goto('/');
  await expect(page.locator('.chart-value')).toHaveText('$0');
  await page.goto('/accounts');
  await page.getByLabel('Show archived accounts').check();
  await page.getByRole('button', { name: 'Everyday bank', exact: true }).click();
  const card = page.getByRole('dialog', { name: 'Everyday bank' });
  await chooseAccountAction(card, 'Restore');
  await checkAccountAction(card, 'Archive', action => expect(action).toBeVisible());
  await page.keyboard.press('Escape');
  await page.goto('/');
  await expect(page.getByText('$500.00', { exact: true }).first()).toBeVisible();
  await page.goto('/');
  await expect(page.locator('.chart-change strong')).toBeVisible();
  await expect(page.locator('.change-percent')).toHaveCount(0);
});

test('a manually valued ERC-20 keeps its full contract and network identity', async ({ page }) => {
  await addAccount(page);
  await page.goto('/assets');
  await page.getByRole('button', { name: 'Add asset', exact: false }).first().click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('radio', { name: 'Crypto', exact: true }).check();
  await dialog.getByRole('combobox', { name: 'Coin', exact: true }).fill('Other');
  await page.getByRole('option', { name: 'Other token — enter details', exact: true }).click();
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
  await dialog.getByLabel('Quantity', { exact: true }).fill('1000');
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

test('agent access is not offered in the demo, which has no server', async ({ page }) => {
  await page.goto('/settings');
  const section = page.getByRole('region', { name: 'AI agents' });
  await expect(section).toBeVisible();
  await expect(section.getByText('Not available in the demo: agents connect to a running server.', { exact: true })).toBeVisible();
  await expect(section.getByRole('button', { name: 'Create token' })).toHaveCount(0);
});

test('layer selection preserves net worth across periods and exposes instrument contributions', async ({ page }) => {
  await addAccount(page);
  await addCash(page, 'Savings', '750');
  await page.goto('/');
  const controls = page.getByRole('group', { name: 'Portfolio layers' });
  const buttons = controls.getByRole('button');
  const toggle = page.getByRole('switch', { name: 'Show layers' });
  await expect(toggle).not.toBeChecked();
  await expect(controls).toHaveCount(0);
  await toggle.check();
  await page.reload();
  await expect(toggle).toBeChecked();
  await expect(buttons).toHaveCount(5);
  await expect(page.locator('.layer-totals strong')).toHaveText('$750');
  await page.getByRole('button', { name: 'Expand Cash & deposits' }).click();
  await expect(page.locator('.movement-panel .detail')).toContainText('USD');
  for (const button of await buttons.all()) await button.click();
  await expect(page.locator('.layer-totals strong')).toHaveText('$0');
  await expect(page.locator('.chart-value')).toHaveText('$750');
  await toggle.uncheck();
  await expect(controls).toHaveCount(0);
  await expect(page.getByRole('region', { name: 'Portfolio change drivers' })).toHaveCount(0);
  await expect(page.locator('.chart-value')).toHaveText('$750');
  await toggle.check();
  await expect(controls.locator('[aria-pressed=false]')).toHaveCount(5);
  await page.getByRole('group', { name: 'History period' }).getByRole('button', { name: '7D', exact: true }).click();
  await expect(controls.locator('[aria-pressed=false]')).toHaveCount(5);
  await controls.getByRole('button', { name: 'Cash & deposits' }).click();
  await expect(page.locator('.layer-totals strong')).toHaveText('$750');
  // A price or balance refresh can update current value before the next history snapshot is saved.
  await page.evaluate(() => {
    const saved = JSON.parse(sessionStorage.getItem('portfolio-demo')!);
    saved.state.positions[0].quantity = '800';
    sessionStorage.setItem('portfolio-demo', JSON.stringify(saved));
  });
  await toggle.uncheck();
  await page.reload();
  await expect(toggle).not.toBeChecked();
  await expect(controls).toHaveCount(0);
  await expect(page.locator('.chart-value')).toHaveText('$800');
  await toggle.check();
  await expect(page.locator('.layer-totals strong')).toHaveText('$800');
});

test('hiding a negative layer keeps the net line at the same height', async ({ page }) => {
  await addAccount(page);
  await addCash(page, 'Savings', '200');
  await page.evaluate(() => {
    const saved = JSON.parse(sessionStorage.getItem('portfolio-demo')!);
    const point = saved.state.snapshots.at(-1);
    saved.state.snapshots = Array.from({ length: 30 }, (_, i) => ({
      ...point, id: crypto.randomUUID(), timestamp: new Date(Date.now() - (30 - i) * 86400000).toISOString(),
      layers: { cash: '200', crypto: '-100', equity: '0', stable: '0', other: '0' },
      valueUsd: '100', items: [], detailed: false, layerHoldings: undefined
    }));
    sessionStorage.setItem('portfolio-demo', JSON.stringify(saved));
  });
  await page.goto('/');
  await page.getByRole('switch', { name: 'Show layers' }).check();
  await expect(page.locator('.movement-panel')).toHaveAttribute('aria-busy', 'false');
  const canvas = page.locator('.hero canvas');
  // Find the ink stroke halfway across the canvas, away from axis labels.
  const lineHeight = () => canvas.evaluate((el: HTMLCanvasElement) => {
    const ink = getComputedStyle(el).getPropertyValue('--ink').trim().slice(1);
    const rgb = [0, 2, 4].map(i => parseInt(ink.slice(i, i + 2), 16));
    const pixels = el.getContext('2d')!.getImageData(Math.floor(el.width / 2), 0, 1, el.height).data;
    for (let y = 0; y < el.height; y++) {
      if (pixels[y * 4 + 3] > 220 && rgb.every((c, i) => Math.abs(pixels[y * 4 + i] - c) < 8)) return y;
    }
    return -1;
  });
  await expect.poll(lineHeight).toBeGreaterThan(0);
  const original = await lineHeight();
  const picker = page.getByRole('group', { name: 'Portfolio layers' });
  await picker.getByRole('button', { name: 'Crypto', exact: true }).click();
  await expect.poll(lineHeight).toBe(original);
  await page.getByRole('button', { name: 'Show all', exact: true }).click();
  await page.getByRole('button', { name: 'Clear all', exact: true }).click();
  await expect(page.locator('.layer-totals strong')).toHaveText('$0');
  await expect.poll(lineHeight).toBe(original);
});
