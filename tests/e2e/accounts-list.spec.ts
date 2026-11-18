import { base58 } from '@scure/base';
import { HDKey } from '@scure/bip32';
import { test, expect } from '@playwright/test';
import type { Account, PortfolioData, Position } from '../../src/lib/domain/types.ts';

test('account rows use balance observation times and keep wallet details and confirmation accessible', async ({ page }, testInfo) => {
  const ownerId = '00000000-0000-4000-8000-000000000001';
  const bank: Account = { id: '00000000-0000-4000-8000-000000000002', ownerId, name: 'Everyday bank', kind: 'bank', address: null, valuationMode: 'detailed', source: 'manual', totalValueUsd: null, totalObservedAt: '2026-10-09T16:00:00Z', observationId: null, detailComplete: true, stale: false, archived: false, version: 1 };
  const wallet: Account = { ...bank, id: '00000000-0000-4000-8000-000000000003', name: 'Public wallet', kind: 'evm', address: `0x${'1'.repeat(40)}`, valuationMode: 'account_total', totalValueUsd: '125', totalObservedAt: '2026-10-08T07:00:00Z', detailComplete: false, observationId: 'wallet-observation' };
  const balance: Position = { id: '00000000-0000-4000-8000-000000000004', ownerId, accountId: bank.id, instrumentId: null, name: 'Current balance', assetType: 'cash', kind: 'standard', direction: 'asset', quantity: '50', valuationMode: 'fx', currency: 'USD', manualUnitPrice: null, manualTotalValue: null, chainId: null, protocol: null, pool: null, observedAt: '2026-10-08T08:00:00Z', priceObservedAt: null, observationId: null, source: 'manual', stale: false, note: '', unlockAt: null, withdrawalRestriction: '', closed: false, version: 1 };
  const data: PortfolioData = {
    accounts: [bank, wallet],
    positions: [balance, { ...balance, id: '00000000-0000-4000-8000-000000000005', observedAt: '2026-10-09T08:00:00Z' }, { ...balance, id: '00000000-0000-4000-8000-000000000006', observedAt: '2026-10-09T17:00:00Z', closed: true }],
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
  await expect(bankRow.locator('time')).toHaveAttribute('title', /Oct 9, 2026.*12:00\s*PM/);
  await expect(walletRow.locator('time')).toHaveAttribute('title', /Oct 8, 2026.*4:00\s*PM/);
  await expect(walletRow).toContainText('Partial breakdown');
  await expect(page.getByRole('button', { name: /Add wallet/ })).toHaveCount(0);
  await expect(page.getByRole('link', { name: /DeBank/ })).toHaveCount(0);
  const details = page.getByRole('button', { name: `Details for ${wallet.name}`, exact: true });
  await expect(details).toHaveAttribute('aria-expanded', 'false');
  await details.focus();
  await details.press('Enter');
  await expect(details).toHaveAttribute('aria-expanded', 'true');
  await expect(page.getByRole('link', { name: /DeBank/ })).toHaveAttribute('href', `https://debank.com/profile/${wallet.address}`);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: testInfo.outputPath('accounts-list.png'), fullPage: true });
  await page.getByRole('button', { name: 'Confirm value manually', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByLabel('Account name', { exact: true })).toHaveValue(wallet.name);
  await expect(dialog.getByLabel('Net value (USD)', { exact: false })).toHaveValue('125');
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(walletRow.locator('time')).toHaveAttribute('datetime', '2026-10-08T12:00:00Z');
  await details.click();
  await expect(page.getByRole('link', { name: /DeBank/ })).toHaveCount(0);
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
  await page.getByRole('button', { name: `Details for ${wallet.name}`, exact: true }).click();
  await page.getByRole('button', { name: 'Delete', exact: true }).click();
  await expect(page.getByText(/Delete Old wallet for good\? Its position and recorded balances are deleted too\./)).toBeVisible();
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(page.getByRole('button', { name: wallet.name, exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Delete', exact: true }).click();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: testInfo.outputPath('delete-account.png'), fullPage: true });
  await page.getByRole('button', { name: 'Delete account', exact: true }).click();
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
  await page.getByRole('button', { name: '+ Add account' }).click();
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
  await page.getByRole('button', { name: 'Details for Cold storage' }).click();
  await expect(page.getByRole('button', { name: 'Sync Bitcoin' })).toBeVisible();
  await expect(page.getByText(xpub, { exact: true })).toHaveCount(0);
});

test('opens the Bitcoin form directly and accepts a converted Rotki ypub', async ({ page }) => {
  const xpub = HDKey.fromMasterSeed(new Uint8Array(32).fill(2)).derive("m/49'/0'/0'").publicExtendedKey;
  const converted = base58.decode(xpub);
  new DataView(converted.buffer).setUint32(0, 0x049d7cb2);
  await page.goto('/accounts');
  await page.getByRole('button', { name: 'Add Bitcoin wallet', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('radio', { name: 'Bitcoin wallet' })).toBeChecked();
  await dialog.getByLabel('Account name').fill('Old savings');
  await dialog.getByLabel('Bitcoin account public key').fill(base58.encode(converted));
  await expect(dialog.getByText(/Nested SegWit.*Original xpub checksum verified/)).toBeVisible();
  await dialog.getByRole('button', { name: 'Add account', exact: true }).click();
  await page.getByRole('button', { name: 'Details for Old savings' }).click();
  await expect(page.getByText('Nested SegWit', { exact: true })).toBeVisible();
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

test('adds a wallet with sync paused at capacity, then switches the slot without archiving either wallet', async ({ page }) => {
  const data = debankPortfolio(10);
  await page.goto('/accounts');
  await page.evaluate(state => sessionStorage.setItem('portfolio-demo', JSON.stringify({ state, version: 1 })), data);
  await page.reload();
  await expect(page.getByText('10 of 10 DeBank sync slots in use')).toBeVisible();
  await page.getByRole('button', { name: '+ Add account', exact: true }).click();
  const form = page.getByRole('dialog');
  await form.getByRole('radio', { name: 'EVM wallet' }).check();
  await form.getByLabel('Account name', { exact: true }).fill('Backup wallet');
  await form.getByLabel(/Public EVM address/).fill(`0x${'a'.repeat(40)}`);
  await form.getByRole('radio', { name: 'DeBank sync' }).check();
  await expect(form.getByRole('checkbox', { name: 'Check balances with DeBank' })).not.toBeChecked();
  await form.getByRole('button', { name: 'Add account', exact: true }).click();
  const row = (name: string) => page.locator('.account-row').filter({ has: page.getByRole('button', { name, exact: true }) });
  await expect(row('Backup wallet')).toContainText('DeBank sync paused');

  await page.getByRole('button', { name: 'Details for Wallet 1', exact: true }).click();
  await page.getByRole('button', { name: 'Pause sync', exact: true }).click();
  await expect(page.getByText('9 of 10 DeBank sync slots in use')).toBeVisible();
  await expect(row('Wallet 1')).toContainText('$125');
  await expect(page.getByRole('button', { name: 'Sync DeBank', exact: true })).toHaveCount(0);

  await page.getByRole('button', { name: 'Details for Backup wallet', exact: true }).click();
  await row('Backup wallet').locator('..').getByRole('button', { name: 'Resume sync', exact: true }).click();
  await expect(page.getByText('10 of 10 DeBank sync slots in use')).toBeVisible();
  await page.reload();
  await expect(row('Wallet 1')).toContainText('DeBank sync paused');
  await expect(row('Backup wallet')).toContainText('DeBank sync on');
});

test('shows why wallets exceed the DeBank cap and promotes the next wallet when a slot opens', async ({ page }) => {
  const data = debankPortfolio(12);
  data.accounts.reverse();
  await page.goto('/accounts');
  await page.evaluate(state => sessionStorage.setItem('portfolio-demo', JSON.stringify({ state, version: 1 })), data);
  await page.reload();
  await expect(page.getByText('10 of 10 DeBank sync slots in use · 2 deferred')).toBeVisible();
  const wallet = page.locator('tbody').filter({ has: page.getByRole('button', { name: 'Wallet 11', exact: true }) });
  await wallet.getByRole('button', { name: 'Details for Wallet 11' }).click();
  await expect(wallet.getByText(/Pause sync on a wallet that has a slot/)).toBeVisible();
  await expect(wallet.getByRole('button', { name: 'Sync DeBank' })).toBeDisabled();
  await expect(wallet.locator('.value-cell')).toContainText('$125');

  const first = page.locator('tbody').filter({ has: page.getByRole('button', { name: 'Wallet 1', exact: true }) });
  await first.getByRole('button', { name: 'Details for Wallet 1' }).click();
  await first.getByRole('button', { name: 'Pause sync' }).click();
  await expect(first.getByText('DeBank sync paused', { exact: true })).toBeVisible();
  await expect(page.getByText('10 of 10 DeBank sync slots in use · 1 deferred')).toBeVisible();
  await expect(wallet.getByRole('button', { name: 'Sync DeBank' })).toBeEnabled();
  await expect(wallet.locator('.value-cell')).toContainText('$125');
});

test('can save a manual account after switching away from a synced account type', async ({ page }) => {
  await page.goto('/accounts');
  await page.getByRole('button', { name: '+ Add account', exact: true }).click();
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
  await page.getByRole('button', { name: '+ Add account', exact: true }).click();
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

test('sorts accounts by each displayed column, keeps unavailable values last and remembers the sort', async ({ page, isMobile }) => {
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
  // Names A to Z is the default and keeps the address clean.
  await expect(names).toHaveText(['Alpha', 'Missing', 'Zebra']);
  await expect(page).toHaveURL(/\/accounts$/);
  await sort('Name');
  await expect(names).toHaveText(['Zebra', 'Missing', 'Alpha']);
  await expect(page).toHaveURL(/\/accounts\?order=desc$/);
  await sort('Type');
  await expect(names).toHaveText(['Missing', 'Zebra', 'Alpha']);
  await expect(page).toHaveURL(/\/accounts\?sort=type$/);
  // Value and update time start largest and newest first; the address names the order only when it is reversed.
  await sort('Value (USD)');
  await expect(names).toHaveText(['Alpha', 'Zebra', 'Missing']);
  await expect(page).toHaveURL(/\/accounts\?sort=value$/);
  await sort('Value (USD)');
  await expect(names).toHaveText(['Zebra', 'Alpha', 'Missing']);
  await expect(page).toHaveURL(/\/accounts\?sort=value&order=asc$/);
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
  // A copied address wins over the remembered sort; an unknown column falls back to names.
  await page.goto('/accounts?sort=value');
  await expect(names).toHaveText(['Alpha', 'Zebra', 'Missing']);
  await page.goto('/accounts?sort=toString');
  await expect(names).toHaveText(['Alpha', 'Missing', 'Zebra']);
  await expect(page).toHaveURL(/\/accounts$/);
});
