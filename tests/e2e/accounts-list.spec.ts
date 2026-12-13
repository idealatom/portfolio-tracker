import { base58 } from '@scure/base';
import { HDKey } from '@scure/bip32';
import { test, expect, type Page } from '@playwright/test';
import { checkAccountAction, chooseAccountAction } from './account-actions';
import type { Account, PortfolioData, Position } from '../../src/lib/domain/types.ts';

test('account rows use balance observation times and the account card keeps wallet details and confirmation accessible', async ({ page }, testInfo) => {
  const ownerId = '00000000-0000-4000-8000-000000000001';
  const bank: Account = { id: '00000000-0000-4000-8000-000000000002', ownerId, name: 'Everyday bank', kind: 'bank', address: null, valuationMode: 'detailed', source: 'manual', totalValueUsd: null, totalObservedAt: '2026-10-09T16:00:00Z', observationId: null, detailComplete: true, stale: false, archived: false, version: 1 };
  const wallet: Account = { ...bank, id: '00000000-0000-4000-8000-000000000003', name: 'Public wallet', kind: 'evm', address: `0x${'1'.repeat(40)}`, valuationMode: 'account_total', totalValueUsd: '125', totalObservedAt: '2026-10-08T07:00:00Z', detailComplete: false, observationId: 'wallet-observation' };
  const balance: Position = { id: '00000000-0000-4000-8000-000000000004', ownerId, accountId: bank.id, instrumentId: null, name: 'Current balance', assetType: 'cash', kind: 'standard', direction: 'asset', quantity: '50', valuationMode: 'fx', currency: 'USD', manualUnitPrice: null, manualTotalValue: null, chainId: null, protocol: null, pool: null, observedAt: '2026-10-08T08:00:00Z', priceObservedAt: null, observationId: null, source: 'manual', stale: false, note: '', unlockAt: null, withdrawalRestriction: '', closed: false, version: 1 };
  const savings: Account = { ...bank, id: '00000000-0000-4000-8000-000000000007', name: 'Savings' };
  const data: PortfolioData = {
    accounts: [bank, wallet, savings],
    positions: [
      balance,
      { ...balance, id: '00000000-0000-4000-8000-000000000005', name: 'Manual investment', assetType: 'private', quantity: null, valuationMode: 'manual_total', manualTotalValue: '25', observedAt: '2026-10-09T08:00:00Z', priceObservedAt: '2026-10-09T08:00:00Z', stale: true },
      { ...balance, id: '00000000-0000-4000-8000-000000000006', observedAt: '2026-10-09T17:00:00Z', closed: true },
      { ...balance, id: '00000000-0000-4000-8000-000000000008', accountId: savings.id }
    ],
    observations: [{ id: 'wallet-observation', ownerId, accountId: wallet.id, positionId: null, source: 'manual', observedAt: '2026-10-08T12:00:00Z', fetchedAt: '2026-10-09T18:00:00Z', sourceAge: null, parserVersion: 'fixture', totalValueUsd: '125', detailComplete: false }],
    instruments: [], quotes: [], snapshots: [], settings: { timezone: 'Asia/Dubai', timeFormat: '12h', observationStartedAt: null }
  };
  await page.goto('/accounts');
  await page.evaluate((state) => sessionStorage.setItem('portfolio-demo', JSON.stringify({ state, version: 1 })), data);
  await page.reload();
  const bankRow = page.locator('.account-row').filter({ has: page.getByRole('button', { name: bank.name, exact: true }) });
  const walletRow = page.locator('.account-row').filter({ has: page.getByRole('button', { name: wallet.name, exact: true }) });
  await expect(bankRow.locator('time')).toHaveAttribute('datetime', '2026-10-09T08:00:00Z');
  await expect(walletRow.locator('time')).toHaveAttribute('datetime', '2026-10-08T12:00:00Z');
  await expect(bankRow.locator('time')).toHaveAccessibleDescription(/Oct 9, 2026.*12:00\s*PM/);
  await expect(walletRow.locator('time')).toHaveAccessibleDescription(/Oct 8, 2026.*4:00\s*PM/);
  // A total entered by hand needs no breakdown into positions, so it raises no warning.
  await expect(walletRow).not.toContainText('Partial breakdown');
  // A wallet's address is in the list, shortened, with a button that copies all of it.
  await expect(walletRow.locator('.account-key')).toHaveText('0x1111…1111');
  await expect(walletRow.getByRole('button', { name: `Copy address of ${wallet.name}` })).toBeVisible();
  await expect(page.getByRole('button', { name: /Add wallet|Add Bitcoin wallet/ })).toHaveCount(0);
  await expect(page.getByRole('link', { name: /DeBank/ })).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: testInfo.outputPath('accounts-list.png'), fullPage: true });
  // The name opens the account's card from the keyboard too.
  await page.getByRole('button', { name: wallet.name, exact: true }).press('Enter');
  const card = page.getByRole('dialog', { name: wallet.name });
  await expect(card.getByRole('link', { name: /DeBank/ })).toHaveAttribute('href', `https://debank.com/profile/${wallet.address}`);
  await expect(card.getByRole('button', { name: 'Confirm all unchanged', exact: true })).toHaveCount(0);
  await chooseAccountAction(card, 'Confirm value manually');
  const form = page.getByRole('dialog', { name: 'Edit account' });
  await expect(form.getByLabel('Account name', { exact: true })).toHaveValue(wallet.name);
  await expect(form.getByLabel('Net value (USD)', { exact: false })).toHaveValue('125');
  await form.getByRole('button', { name: 'Cancel', exact: true }).click();
  // Leaving the form returns to the card it was opened from.
  await expect(card).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(card).toBeHidden();
  await expect(walletRow.locator('time')).toHaveAttribute('datetime', '2026-10-08T12:00:00Z');

  await bankRow.getByRole('button', { name: bank.name, exact: true }).click();
  const bankCard = page.getByRole('dialog', { name: bank.name });
  const positionsHeading = bankCard.locator('.section-heading', { hasText: 'Account positions' });
  const confirmAll = positionsHeading.getByRole('button', { name: 'Confirm all unchanged', exact: true });
  await expect(positionsHeading.getByRole('button', { name: 'Add asset', exact: true })).toBeVisible();
  await expect(confirmAll).toBeVisible();
  await confirmAll.scrollIntoViewIfNeeded();
  await page.screenshot({ path: testInfo.outputPath('account-confirm-all.png') });
  await bankCard.getByRole('searchbox', { name: 'Search assets' }).fill('No matching name');
  await confirmAll.click();
  await expect(bankCard.getByText('Balances confirmed.', { exact: true })).toBeVisible();
  const saved = await page.evaluate(() => JSON.parse(sessionStorage.getItem('portfolio-demo')!).state as PortfolioData);
  const checkedAt = saved.positions[0].observedAt;
  expect(Date.parse(checkedAt)).toBeGreaterThan(Date.now() - 60_000);
  expect(saved.positions).toEqual([
    { ...data.positions[0], observedAt: checkedAt, version: 2 },
    { ...data.positions[1], observedAt: checkedAt, priceObservedAt: checkedAt, stale: false, version: 2 },
    data.positions[2],
    data.positions[3]
  ]);
  expect(saved.accounts).toEqual(data.accounts);
  expect(saved.snapshots).toHaveLength(1);
});

test('a click anywhere on a row opens the account, and its menu acts on the row without opening it', async ({ page }) => {
  const ownerId = '00000000-0000-4000-8000-000000000001';
  const bank: Account = { id: '00000000-0000-4000-8000-000000000002', ownerId, name: 'Everyday bank', kind: 'bank', address: null, valuationMode: 'detailed', source: 'manual', totalValueUsd: null, totalObservedAt: null, observationId: null, detailComplete: true, stale: false, archived: false, version: 1 };
  const cash: Position = { id: '00000000-0000-4000-8000-000000000004', ownerId, accountId: bank.id, instrumentId: null, name: 'Current balance', assetType: 'cash', kind: 'standard', direction: 'asset', quantity: '300', valuationMode: 'fx', currency: 'USD', manualUnitPrice: null, manualTotalValue: null, chainId: null, protocol: null, pool: null, observedAt: new Date().toISOString(), priceObservedAt: null, observationId: null, source: 'manual', stale: false, note: '', unlockAt: null, withdrawalRestriction: '', closed: false, version: 1 };
  const savings: Account = { ...bank, id: '00000000-0000-4000-8000-000000000003', name: 'Savings bank' };
  const data: PortfolioData = { accounts: [bank, savings], positions: [cash, { ...cash, id: '00000000-0000-4000-8000-000000000005', accountId: savings.id, quantity: '100' }], observations: [], instruments: [], quotes: [], snapshots: [], settings: { timezone: 'UTC', observationStartedAt: null } };
  await page.addInitScript(state => { if (!sessionStorage.getItem('portfolio-demo')) sessionStorage.setItem('portfolio-demo', JSON.stringify({ state, version: 1 })); }, data);
  await page.goto('/accounts');
  const row = page.locator('.account-row').filter({ has: page.getByRole('button', { name: bank.name, exact: true }) });
  await expect(page.locator('.accounts-total')).toContainText('$400');
  await expect(row.locator('.share-cell')).toHaveText('75.0%');
  // The asset count has a column of its own, and joins the line under the name on a phone.
  await expect(row.locator('.assets-cell')).toHaveText('1');
  await expect(row.locator('.account-meta').first()).toHaveText('Bank · 1 asset');
  await row.locator('.value-cell').click();
  const card = page.getByRole('dialog', { name: bank.name });
  // The card sums the account up in one line, the same for every type.
  await expect(card.locator('.summary-line > span')).toHaveText(['Bank', 'Entered by hand', '1 asset', '75.0% of portfolio', /^Checked /]);
  await page.keyboard.press('Escape');

  await page.getByRole('button', { name: `Actions for ${bank.name}`, exact: true }).click();
  await page.getByRole('menuitem', { name: 'Archive', exact: true }).click();
  await expect(card).toBeHidden();
  await expect(row).toHaveCount(0);
  await expect(page.locator('.accounts-total')).toContainText('$100');
  // Archiving needs no confirmation because the notice offers the way back.
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(page.getByText('Account restored.')).toBeVisible();
  await expect(row).toHaveCount(1);
  await expect(page.locator('.accounts-total')).toContainText('$400');
});

test('deletes an archived wallet for good after confirmation and keeps the other accounts', async ({ page }, testInfo) => {
  const ownerId = '00000000-0000-4000-8000-000000000001';
  const bank: Account = { id: '00000000-0000-4000-8000-000000000002', ownerId, name: 'Everyday bank', kind: 'bank', address: null, valuationMode: 'detailed', source: 'manual', totalValueUsd: null, totalObservedAt: null, observationId: null, detailComplete: true, stale: false, archived: false, version: 1 };
  const wallet: Account = { ...bank, id: '00000000-0000-4000-8000-000000000003', name: 'Old wallet', kind: 'evm', address: `0x${'1'.repeat(40)}`, archived: true };
  const balance: Position = { id: '00000000-0000-4000-8000-000000000004', ownerId, accountId: wallet.id, instrumentId: null, name: 'Wallet cash', assetType: 'cash', kind: 'standard', direction: 'asset', quantity: '50', valuationMode: 'fx', currency: 'USD', manualUnitPrice: null, manualTotalValue: null, chainId: null, protocol: null, pool: null, observedAt: '2026-10-08T08:00:00Z', priceObservedAt: null, observationId: null, source: 'manual', stale: false, note: '', unlockAt: null, withdrawalRestriction: '', closed: false, version: 1 };
  const data: PortfolioData = { accounts: [bank, wallet], positions: [balance], observations: [], instruments: [], quotes: [], snapshots: [], settings: { timezone: 'UTC', observationStartedAt: null } };
  await page.goto('/accounts');
  await page.evaluate((state) => sessionStorage.setItem('portfolio-demo', JSON.stringify({ state, version: 1 })), data);
  await page.reload();
  await page.getByLabel('Show archived accounts').check();
  const remove = async () => {
    await page.getByRole('button', { name: `Actions for ${wallet.name}`, exact: true }).click();
    await page.getByRole('menuitem', { name: 'Delete…', exact: true }).click();
  };
  await remove();
  const confirm = page.getByRole('dialog', { name: 'Delete account?' });
  await expect(confirm.getByText(/Delete Old wallet for good\? Its position and recorded balances are deleted too\./)).toBeVisible();
  // An archived account is already out of the portfolio, so there is nothing to archive instead.
  await expect(confirm.getByRole('button', { name: 'Archive instead' })).toHaveCount(0);
  await confirm.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(confirm).toBeHidden();
  await expect(page.getByRole('button', { name: wallet.name, exact: true })).toBeVisible();
  // The card's Delete asks the same question over the card.
  await page.getByRole('button', { name: wallet.name, exact: true }).click();
  await chooseAccountAction(page.getByRole('dialog', { name: wallet.name }), 'Delete');
  await expect(confirm).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: testInfo.outputPath('delete-account.png'), fullPage: true });
  await confirm.getByRole('button', { name: 'Delete account', exact: true }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByText('Account deleted.')).toBeVisible();
  await expect(page.getByRole('button', { name: wallet.name, exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: bank.name, exact: true })).toBeVisible();
  const saved = await page.evaluate(() => JSON.parse(sessionStorage.getItem('portfolio-demo')!).state as PortfolioData);
  expect(saved.accounts.map((account) => account.id)).toEqual([bank.id]);
  expect(saved.positions).toEqual([]);
});

test('adds an xpub wallet in automatic mode and shows when its balance is pending', async ({ page }) => {
  const xpub = HDKey.fromMasterSeed(new Uint8Array(32).fill(1)).derive("m/84'/0'/0'").publicExtendedKey;
  await page.goto('/accounts');
  await page.getByRole('button', { name: 'Add account', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('radio', { name: 'Bitcoin wallet' }).check();
  await dialog.getByLabel('Account name').fill('Cold storage');
  await dialog.getByLabel('Bitcoin account public key').fill(xpub);
  await expect(dialog.getByLabel('Address format')).toHaveValue('auto');
  await dialog.getByRole('button', { name: 'Add account', exact: true }).click();
  const row = page.locator('.account-row').filter({ has: page.getByRole('button', { name: 'Cold storage', exact: true }) });
  await expect(row).toContainText('Awaiting first sync');
  await expect(row).not.toContainText('$0.00');
  const icon = row.locator('.account-name img');
  await expect(icon).toHaveAttribute('src', /^data:image\/svg\+xml,/);
  await expect.poll(() => icon.evaluate((image: HTMLImageElement) => image.naturalWidth)).toBeGreaterThan(0);
  await page.getByRole('button', { name: 'Cold storage', exact: true }).click();
  await checkAccountAction(page.getByRole('dialog', { name: 'Cold storage' }), 'Sync Bitcoin', action => expect(action).toBeVisible());
  // Editing shows the key the wallet is tied to and says how to track another one.
  await chooseAccountAction(page.getByRole('dialog', { name: 'Cold storage' }), 'Edit');
  const form = page.getByRole('dialog', { name: 'Edit account' });
  await expect(form.getByText(xpub, { exact: true })).toBeVisible();
  await expect(form.getByText(/Automatic address format\. The public key can’t be changed.*add a new account and archive this one/)).toBeVisible();
  await form.getByRole('button', { name: 'Cancel', exact: true }).click();
  // The whole key shows in the card, to read and copy.
  await expect(page.getByRole('dialog', { name: 'Cold storage' }).getByText(xpub, { exact: true })).toBeVisible();
  await expect(page.getByRole('dialog', { name: 'Cold storage' }).getByRole('button', { name: 'Copy public key' })).toBeVisible();
});

test('keeps a Bitcoin wallet by hand with one net value, the same way as an EVM wallet', async ({ page }) => {
  const xpub = HDKey.fromMasterSeed(new Uint8Array(32).fill(3)).derive("m/84'/0'/0'").publicExtendedKey;
  await page.goto('/accounts');
  await page.getByRole('button', { name: 'Add account', exact: true }).click();
  const form = page.getByRole('dialog', { name: 'Add account' });
  await form.getByRole('radio', { name: 'Bitcoin wallet' }).check();
  await form.getByLabel('Account name').fill('Paper wallet');
  await form.getByLabel('Bitcoin account public key').fill(xpub);
  // Both wallet types choose their balance source and, by hand, their valuation in the same controls.
  await expect(form.getByRole('radio', { name: 'Bitcoin sync' })).toBeChecked();
  await form.getByRole('radio', { name: 'Manual' }).check();
  await form.getByRole('radio', { name: 'One net value' }).check();
  await form.getByLabel('Net value (USD)').fill('1234');
  await expect(form.getByLabel('Website for icon')).toBeVisible();
  await form.getByRole('button', { name: 'Add account', exact: true }).click();
  const row = page.locator('.account-row').filter({ has: page.getByRole('button', { name: 'Paper wallet', exact: true }) });
  await expect(row.locator('.value-cell')).toHaveText('$1,234');
  await expect(row).not.toContainText('Awaiting first sync');
  await page.getByRole('button', { name: 'Actions for Paper wallet', exact: true }).click();
  await expect(page.getByRole('menuitem', { name: /Sync|Pause/ })).toHaveCount(0);
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Paper wallet', exact: true }).click();
  const card = page.getByRole('dialog', { name: 'Paper wallet' });
  await expect(card.locator('.summary-line > span')).toHaveText(['Bitcoin wallet', 'Entered by hand', 'One net value', '100.0% of portfolio', /^Checked /]);
  await expect(card.getByText(xpub, { exact: true })).toBeVisible();
  await checkAccountAction(card, 'Confirm value manually', action => expect(action).toBeVisible());
  await checkAccountAction(card, 'Sync Bitcoin', action => expect(action).toHaveCount(0));
});

test('adds a Bitcoin wallet from the account form and accepts a converted Rotki ypub', async ({ page }) => {
  const xpub = HDKey.fromMasterSeed(new Uint8Array(32).fill(2)).derive("m/49'/0'/0'").publicExtendedKey;
  const converted = base58.decode(xpub);
  new DataView(converted.buffer).setUint32(0, 0x049d7cb2);
  await page.goto('/accounts');
  // Bitcoin wallets are one of the account types; there is no separate button for them.
  await expect(page.getByRole('button', { name: 'Add Bitcoin wallet' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Add account', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('radio', { name: 'Bitcoin wallet' }).check();
  await dialog.getByLabel('Account name').fill('Old savings');
  await dialog.getByLabel('Bitcoin account public key').fill(base58.encode(converted));
  await expect(dialog.getByText(/Nested SegWit.*Original xpub checksum verified/)).toBeVisible();
  await dialog.getByRole('button', { name: 'Add account', exact: true }).click();
  await page.getByRole('button', { name: 'Old savings', exact: true }).click();
  await expect(page.getByRole('dialog', { name: 'Old savings' }).getByText('Nested SegWit', { exact: true })).toBeVisible();
});

function debankPortfolio(count: number): PortfolioData {
  const ownerId = '00000000-0000-4000-8000-000000000001';
  const wallets: Account[] = Array.from({ length: count }, (_, index) => ({
    id: `00000000-0000-4000-8000-${String(index + 100).padStart(12, '0')}`, ownerId, name: `Wallet ${index + 1}`, kind: 'evm',
    address: `0x${String(index + 1).padStart(40, '0')}`, valuationMode: 'account_total', source: 'debank', totalValueUsd: '125',
    totalObservedAt: '2026-10-08T07:00:00Z', observationId: null, detailComplete: false, stale: false, archived: false, version: 1
  }));
  return { accounts: wallets, positions: [], observations: [], instruments: [], quotes: [], snapshots: [], settings: { timezone: 'UTC', observationStartedAt: null } };
}

/** Switches an account's balance source in its edit form, confirming what that does to the account. */
async function switchSource(page: Page, name: string, source: string) {
  await page.getByRole('button', { name: `Actions for ${name}`, exact: true }).click();
  await page.getByRole('menuitem', { name: 'Edit', exact: true }).click();
  const form = page.getByRole('dialog', { name: 'Edit account' });
  await form.getByRole('radio', { name: source, exact: true }).check();
  await expect(form.getByText('Confirm balance source change')).toBeVisible();
  await form.getByLabel(/I understand/).check();
  await form.getByRole('button', { name: 'Save account', exact: true }).click();
  await expect(form).toBeHidden();
}

test('adds a wallet as Manual when every DeBank slot is in use, then frees a slot by turning another wallet Manual', async ({ page }) => {
  const data = debankPortfolio(10);
  await page.goto('/accounts');
  await page.evaluate(state => sessionStorage.setItem('portfolio-demo', JSON.stringify({ state, version: 1 })), data);
  await page.reload();
  await expect(page.getByText('10 of 10 DeBank sync slots in use')).toBeVisible();
  await page.getByRole('button', { name: 'Add account', exact: true }).click();
  const form = page.getByRole('dialog');
  await form.getByRole('radio', { name: 'EVM wallet' }).check();
  await form.getByLabel('Account name', { exact: true }).fill('Backup wallet');
  await form.getByLabel(/Public EVM address/).fill(`0x${'a'.repeat(40)}`);
  await form.getByRole('radio', { name: 'DeBank sync' }).check();
  // There is no pause: a sync is on or the wallet is kept by hand, and a full slot list says which to choose.
  await expect(form.getByRole('checkbox', { name: /Check balances/ })).toHaveCount(0);
  await expect(form.getByText(/All DeBank sync slots on this server are in use. Add this wallet as Manual/)).toBeVisible();
  await expect(form.getByRole('button', { name: 'Add account', exact: true })).toBeDisabled();
  await form.getByRole('radio', { name: 'Manual', exact: true }).check();
  await form.getByRole('button', { name: 'Add account', exact: true }).click();
  const row = (name: string) => page.locator('.account-row').filter({ has: page.getByRole('button', { name, exact: true }) });
  await expect(row('Backup wallet')).not.toContainText('DeBank');
  await page.getByRole('button', { name: 'Actions for Backup wallet', exact: true }).click();
  await expect(page.getByRole('menuitem', { name: /Pause|Resume/ })).toHaveCount(0);
  await page.keyboard.press('Escape');

  await switchSource(page, 'Wallet 1', 'Manual');
  await expect(page.getByText('9 of 10 DeBank sync slots in use')).toBeVisible();
  await expect(row('Wallet 1')).toContainText('$125');
  await page.getByRole('button', { name: 'Wallet 1', exact: true }).click();
  const card = page.getByRole('dialog', { name: 'Wallet 1' });
  await expect(card.locator('.summary-line')).toContainText('Entered by hand');
  await checkAccountAction(card, 'Sync DeBank', action => expect(action).toHaveCount(0));
  await page.keyboard.press('Escape');

  await switchSource(page, 'Backup wallet', 'DeBank sync');
  await expect(page.getByText('10 of 10 DeBank sync slots in use')).toBeVisible();
  await page.reload();
  await expect(row('Wallet 1')).not.toContainText('DeBank');
  await expect(row('Backup wallet')).toContainText('EVM wallet · DeBank');
});

test('offers Connect for a migrated OwnIt account and Sync for a connected one', async ({ page, isMobile }, testInfo) => {
  const data = debankPortfolio(2);
  data.accounts = data.accounts.map((row, i) => ({
    ...row, name: i ? 'Connected' : 'Migrated', kind: 'a2dao', source: 'ownit', address: null,
    valuationMode: 'detailed', totalValueUsd: null, ...(i ? { ownitId: 'demo' } : {})
  }));
  await page.goto('/accounts');
  await page.evaluate(state => sessionStorage.setItem('portfolio-demo', JSON.stringify({ state, version: 1 })), data);
  await page.reload();
  const migrated = page.locator('.account-row').filter({ has: page.getByRole('button', { name: 'Migrated', exact: true }) });
  await expect(migrated).toContainText('Connect OwnIt');
  await expect(migrated.locator('.row-sync')).toHaveCount(0);
  const sync = page.getByRole('button', { name: 'Sync OwnIt for Connected' });
  if (isMobile) await expect(sync).toBeHidden();
  else await expect(sync).toBeVisible();
  await migrated.getByRole('button', { name: 'Actions for Migrated' }).click();
  await expect(page.getByRole('menuitem', { name: 'Connect OwnIt' })).toBeVisible();
  await expect(page.getByRole('menuitem', { name: 'Sync OwnIt' })).toHaveCount(0);
  await page.screenshot({ path: testInfo.outputPath('ownit-actions.png'), animations: 'disabled', scale: 'css' });
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Actions for Connected' }).click();
  await expect(page.getByRole('menuitem', { name: 'Sync OwnIt' })).toBeEnabled();
});

test('syncs from desktop rows and compact menus while respecting the DeBank cap', async ({ page, isMobile }, testInfo) => {
  await page.clock.install({ time: new Date('2026-10-08T07:23:00Z') });
  const data = debankPortfolio(12);
  data.accounts.reverse();
  await page.goto('/accounts');
  await page.evaluate(state => sessionStorage.setItem('portfolio-demo', JSON.stringify({ state, version: 1 })), data);
  await page.reload();
  await expect(page.getByText('10 of 10 DeBank sync slots in use · 2 deferred')).toBeVisible();
  const wallet = page.locator('.account-row').filter({ has: page.getByRole('button', { name: 'Wallet 11', exact: true }) });
  await expect(wallet).toContainText('No sync slot');
  const sync = page.getByRole('button', { name: 'Sync DeBank for Wallet 11', exact: true });
  const actions = wallet.getByRole('button', { name: 'Actions for Wallet 11', exact: true });
  const syncMenu = page.getByRole('menuitem', { name: 'Sync DeBank', exact: true });
  if (isMobile) {
    await expect(sync).toBeHidden();
    const portrait = page.viewportSize()!;
    await page.setViewportSize({ width: 844, height: 390 });
    await expect(sync).toBeHidden();
    await page.setViewportSize(portrait);
    await actions.click();
    await expect(syncMenu).toBeDisabled();
    await page.keyboard.press('Escape');
  } else {
    await expect(sync).toBeVisible();
    await expect(sync).toBeDisabled();
  }
  await expect(wallet.locator('.value-cell')).toContainText('$125');
  await wallet.getByRole('button', { name: 'Wallet 11', exact: true }).click();
  const card = page.getByRole('dialog', { name: 'Wallet 11' });
  await expect(card.getByText(/Switch a wallet that has a slot to Manual/)).toBeVisible();
  await checkAccountAction(card, 'Sync DeBank', action => expect(action).toBeDisabled());
  await page.keyboard.press('Escape');

  await switchSource(page, 'Wallet 1', 'Manual');
  await expect(page.getByText('10 of 10 DeBank sync slots in use · 1 deferred')).toBeVisible();
  await expect(wallet).not.toContainText('No sync slot');
  await expect(page.getByRole('button', { name: 'Sync DeBank for Wallet 1', exact: true })).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.getByRole('button', { name: 'Dismiss notification' }).click();
  await expect(page.getByText('Account saved.', { exact: true })).toBeHidden();
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({ path: testInfo.outputPath('account-sync.png'), animations: 'disabled', scale: 'css' });
  const viewport = page.viewportSize();
  if (isMobile) {
    await expect(sync).toBeHidden();
    await actions.click();
    await expect(syncMenu).toBeEnabled();
    await page.screenshot({ path: testInfo.outputPath('account-sync-menu.png'), animations: 'disabled', scale: 'css' });
    await syncMenu.click();
  } else if (viewport) {
    const updated = wallet.locator('.balance-line time');
    await expect(updated).toHaveText('23 minutes ago');
    for (const [width, showsButton] of [[701, false], [800, true], [901, false]] as const) {
      await page.setViewportSize({ ...viewport, width });
      if (!showsButton) {
        await expect(sync).toBeHidden();
        continue;
      }
      await expect(sync).toBeVisible();
      const timeBox = (await updated.boundingBox())!;
      const syncBox = (await sync.boundingBox())!;
      expect(timeBox.x + timeBox.width).toBeLessThan(syncBox.x);
    }
    await page.setViewportSize(viewport);
    await expect(sync).toBeEnabled();
    await sync.click();
  }
  await expect(page.getByText(/^Demo mode uses manual values/)).toBeVisible();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await wallet.getByRole('button', { name: 'Wallet 11', exact: true }).click();
  await checkAccountAction(card, 'Sync DeBank', action => expect(action).toBeEnabled());
  await expect(wallet.locator('.value-cell')).toContainText('$125');
});

test('shows where Binance keys go, and why the demo keeps exchanges manual', async ({ page }) => {
  await page.goto('/accounts');
  await page.getByRole('button', { name: 'Add account', exact: true }).click();
  const form = page.getByRole('dialog', { name: 'Add account' });
  await form.getByRole('radio', { name: 'Exchange' }).check();
  // The choice is there, as on a server, but the demo has no server to read Binance with.
  await expect(form.getByRole('radio', { name: 'Binance sync' })).toBeDisabled();
  await expect(form.getByText(/Binance sync connects on your own server, where you enter a read-only API key/)).toBeVisible();
  await expect(form.getByRole('radio', { name: 'Manual', exact: true })).toBeChecked();
});

test('can save a manual account after switching away from a synced account type', async ({ page }) => {
  await page.goto('/accounts');
  await page.getByRole('button', { name: 'Add account', exact: true }).click();
  const form = page.getByRole('dialog');
  await form.getByRole('radio', { name: 'EVM wallet' }).check();
  await form.getByRole('radio', { name: 'DeBank sync' }).check();
  await form.getByRole('radio', { name: 'Bank', exact: true }).check();
  await form.getByLabel('Account name').fill('New savings account');
  await form.getByRole('button', { name: 'Add account', exact: true }).click();
  await expect(page.getByRole('button', { name: 'New savings account', exact: true })).toBeVisible();
});

test('shows zero for a synced empty exchange and an unknown value before its first sync', async ({ page }) => {
  const ownerId = '00000000-0000-4000-8000-000000000001';
  const pending: Account = {
    id: '00000000-0000-4000-8000-000000000002', ownerId, name: 'Pending Binance', kind: 'exchange', source: 'binance',
    address: null, valuationMode: 'detailed', totalValueUsd: null, totalObservedAt: null, observationId: null,
    detailComplete: false, stale: true, archived: false, version: 1
  };
  const synced: Account = { ...pending, id: '00000000-0000-4000-8000-000000000003', name: 'Empty Binance',
    totalObservedAt: '2026-11-01T12:00:00Z', detailComplete: true, stale: false };
  const data: PortfolioData = { accounts: [pending, synced], positions: [], observations: [], instruments: [], quotes: [], snapshots: [],
    settings: { timezone: 'UTC', observationStartedAt: null } };
  await page.addInitScript(state => sessionStorage.setItem('portfolio-demo', JSON.stringify({ state, version: 1 })), data);
  await page.goto('/accounts');
  const value = (name: string) => page.locator('.account-row').filter({ has: page.getByRole('button', { name, exact: true }) }).locator('.value-cell strong');
  await expect(value(synced.name)).toHaveText('$0.00');
  await expect(value(pending.name)).toHaveText('Not valued');
});

test('warns on matching names and blocks a differently named copy of an archived wallet address', async ({ page }) => {
  const ownerId = '00000000-0000-4000-8000-000000000001';
  const address = `0x${'a'.repeat(40)}`;
  const wallet: Account = { id: '00000000-0000-4000-8000-000000000002', ownerId, name: 'Main Wallet', kind: 'evm', address, valuationMode: 'detailed', source: 'manual', totalValueUsd: null, totalObservedAt: null, observationId: null, detailComplete: false, stale: false, archived: true, version: 1 };
  const data: PortfolioData = { accounts: [wallet], positions: [], observations: [], instruments: [], quotes: [], snapshots: [], settings: { timezone: 'UTC', observationStartedAt: null } };
  await page.goto('/accounts');
  await page.evaluate(state => sessionStorage.setItem('portfolio-demo', JSON.stringify({ state, version: 1 })), data);
  await page.reload();
  await page.getByRole('button', { name: 'Add account', exact: true }).click();
  const form = page.getByRole('dialog');
  await form.getByRole('radio', { name: 'EVM wallet' }).check();
  const name = form.getByLabel('Account name', { exact: true });
  const addressField = form.getByLabel(/Public EVM address/);
  const save = form.getByRole('button', { name: 'Add account', exact: true });

  await name.fill('Unrelated label');
  await addressField.fill(`0x${'A'.repeat(40)}`);
  await expect(form.getByText(/This address already exists as “Main Wallet” \(archived\)/)).toBeVisible();
  await expect(save).toBeDisabled();

  await name.fill('main   wallet');
  await addressField.fill(`0x${'b'.repeat(40)}`);
  await expect(form.getByText(/Possible duplicate: “Main Wallet” \(archived\)/)).toBeVisible();
  await save.click();
  await expect(page.getByText('Possible duplicate name', { exact: true })).toHaveCount(1);
  await page.getByLabel('Show archived accounts').check();
  await expect(page.getByText('Possible duplicate name', { exact: true })).toHaveCount(2);
});

test('sorts accounts by each displayed column, largest first by default, keeps unavailable values last and remembers the sort', async ({ page, isMobile }) => {
  await page.goto('/accounts');
  await page.evaluate(() => {
    const base = { ownerId: 'owner', address: null, observationId: null, detailComplete: false, stale: false, version: 1 };
    const saved = { version: 1, state: { accounts: [] as unknown[], positions: [] as unknown[], observations: [] as unknown[], instruments: [], quotes: [], snapshots: [], settings: { timezone: 'UTC', observationStartedAt: null } } };
    saved.state.accounts = [
      { ...base, id: 'a', name: 'Zebra', kind: 'bank', valuationMode: 'account_total', totalValueUsd: '9', totalObservedAt: '2026-01-01T00:00:00Z', source: 'manual', archived: false },
      { ...base, id: 'b', name: 'Alpha', kind: 'broker', valuationMode: 'account_total', totalValueUsd: '100', totalObservedAt: '2026-02-01T00:00:00Z', source: 'manual', archived: false },
      { ...base, id: 'c', name: 'Missing', kind: 'bank', valuationMode: 'detailed', totalValueUsd: null, totalObservedAt: null, archived: false }
    ];
    saved.state.positions = []; saved.state.observations = [];
    sessionStorage.setItem('portfolio-demo', JSON.stringify(saved));
  });
  await page.reload();
  const names = page.locator('.account-row .name-cell .account-name > span:last-child');
  const sort = (name: string) => page.getByRole('button', { name, exact: true }).filter({ visible: true }).click();
  if (isMobile) await expect(page.getByRole('group', { name: 'Sort accounts' })).toBeVisible();
  // Largest value first is the default and keeps the address clean.
  await expect(names).toHaveText(['Alpha', 'Zebra', 'Missing']);
  await expect(page).toHaveURL(/\/accounts$/);
  await sort('Account');
  await expect(names).toHaveText(['Alpha', 'Missing', 'Zebra']);
  await expect(page).toHaveURL(/\/accounts\?sort=name$/);
  await sort('Account');
  await expect(names).toHaveText(['Zebra', 'Missing', 'Alpha']);
  await expect(page).toHaveURL(/\/accounts\?sort=name&order=desc$/);
  // Value and balance time start largest and newest first; the address names the order only when it is reversed.
  await sort('Value');
  await expect(names).toHaveText(['Alpha', 'Zebra', 'Missing']);
  await expect(page).toHaveURL(/\/accounts$/);
  await sort('Value');
  await expect(names).toHaveText(['Zebra', 'Alpha', 'Missing']);
  await expect(page).toHaveURL(/\/accounts\?order=asc$/);
  // A net value entered without a breakdown has no assets to count, so it shows a dash and sorts last.
  await expect(page.locator('.account-row').filter({ hasText: 'Alpha' }).locator('.assets-cell')).toHaveText('—');
  await sort('Assets');
  await expect(names).toHaveText(['Missing', 'Alpha', 'Zebra']);
  await expect(page).toHaveURL(/\/accounts\?sort=assets$/);
  await sort('Share');
  await expect(names).toHaveText(['Alpha', 'Zebra', 'Missing']);
  await expect(page).toHaveURL(/\/accounts\?sort=share$/);
  await sort('Updated');
  await expect(names).toHaveText(['Alpha', 'Zebra', 'Missing']);
  await sort('Updated');
  await expect(names).toHaveText(['Zebra', 'Alpha', 'Missing']);
  await expect(page).toHaveURL(/\/accounts\?sort=updated&order=asc$/);
  // The sort stays for the session, also when the page opens without it in the address.
  await page.goto('/accounts');
  await expect(names).toHaveText(['Zebra', 'Alpha', 'Missing']);
  await expect(page).toHaveURL(/\/accounts\?sort=updated&order=asc$/);
  await expect(page.getByRole('button', { name: 'Updated', exact: true }).filter({ visible: true })).toHaveAttribute('aria-pressed', 'true');
  // A copied address wins over the remembered sort; an unknown column falls back to the largest value first.
  await page.goto('/accounts?sort=name');
  await expect(names).toHaveText(['Alpha', 'Missing', 'Zebra']);
  await page.goto('/accounts?sort=toString');
  await expect(names).toHaveText(['Alpha', 'Zebra', 'Missing']);
  await expect(page).toHaveURL(/\/accounts$/);
});

test('flags a balance checked by hand more than a month ago and explains a scheduled DeBank wait without a warning', async ({ page }) => {
  const ownerId = '00000000-0000-4000-8000-000000000001';
  const day = 86_400_000, now = Date.now();
  const bank: Account = { id: '00000000-0000-4000-8000-000000000002', ownerId, name: 'Old bank', kind: 'bank', address: null, valuationMode: 'detailed', source: 'manual', totalValueUsd: null, totalObservedAt: null, observationId: null, detailComplete: true, stale: false, archived: false, version: 1 };
  const cash: Position = { id: '00000000-0000-4000-8000-000000000004', ownerId, accountId: bank.id, instrumentId: null, name: 'Current balance', assetType: 'cash', kind: 'standard', direction: 'asset', quantity: '50', valuationMode: 'fx', currency: 'USD', manualUnitPrice: null, manualTotalValue: null, chainId: null, protocol: null, pool: null, observedAt: new Date(now - 40 * day).toISOString(), priceObservedAt: null, observationId: null, source: 'manual', stale: false, note: '', unlockAt: null, withdrawalRestriction: '', closed: false, version: 1 };
  const fresh: Account = { ...bank, id: '00000000-0000-4000-8000-000000000003', name: 'Fresh bank' };
  const synced = new Date(now - 3_600_000).toISOString();
  const wallet: Account = { ...bank, id: '00000000-0000-4000-8000-000000000005', name: 'Synced wallet', kind: 'evm', address: `0x${'5'.repeat(40)}`, source: 'debank', totalValueUsd: '80', totalObservedAt: synced, observationId: 'sync' };
  const token: Position = { ...cash, id: '00000000-0000-4000-8000-000000000007', accountId: wallet.id, name: 'ETH', assetType: 'crypto', quantity: '0.03', valuationMode: 'manual_total', manualTotalValue: '80', chainId: '1', observedAt: synced, priceObservedAt: synced, observationId: 'sync', source: 'debank' };
  const data: PortfolioData = {
    accounts: [bank, fresh, wallet],
    positions: [cash, { ...cash, id: '00000000-0000-4000-8000-000000000006', accountId: fresh.id, observedAt: new Date(now - 2 * day).toISOString() }, token],
    observations: [{ id: 'sync', ownerId, accountId: wallet.id, positionId: null, source: 'debank', observedAt: synced, fetchedAt: synced, sourceAge: 'just now', parserVersion: 'fixture', totalValueUsd: '80', detailComplete: true }],
    instruments: [], quotes: [], snapshots: [], settings: { timezone: 'UTC', observationStartedAt: null }
  };
  await page.addInitScript(state => {
    if (sessionStorage.getItem('portfolio-demo')) return;
    sessionStorage.setItem('portfolio-demo', JSON.stringify({ state, version: 1, refresh: { status: 'success', errors: [], accountErrors: [{ source: 'debank', accountId: state.accounts[2].id, code: 'frequency', retryAfter: '2026-12-01T10:00:00Z' }] } }));
  }, data);
  await page.goto('/accounts');
  const row = (name: string) => page.locator('.account-row').filter({ has: page.getByRole('button', { name, exact: true }) });
  await expect(row('Old bank').locator('.balance-line')).toHaveClass(/overdue/);
  await expect(row('Old bank')).toContainText('Check balance');
  await expect(row('Fresh bank').locator('.balance-line')).not.toHaveClass(/overdue/);
  await expect(row('Fresh bank')).not.toContainText('Check balance');
  // The scheduled wait is not a problem: no raw code and no warning in the list.
  // The time alone; the green dot says a sync keeps it.
  await expect(row('Synced wallet').locator('.balance-line')).toHaveText('1 hour ago');
  await expect(row('Synced wallet')).not.toContainText('frequency');
  await expect(row('Synced wallet').locator('.status-dot')).toHaveClass(/ok/);
  await row('Synced wallet').getByRole('button', { name: 'Synced wallet', exact: true }).click();
  const card = page.getByRole('dialog', { name: 'Synced wallet' });
  await expect(card.locator('.status-badge')).toHaveText('Last sync successful');
  await expect(card).toContainText(/Next automatic sync: Dec 1, 2026/);
});
