import { test, expect, type Page } from '@playwright/test';
import type { Account, PortfolioData } from '../../src/lib/domain/types.ts';

const ownerId = '00000000-0000-4000-8000-000000000001';
const wallet = (id: string, address: string, name: string, websiteUrl: string | null = null): Account => ({
  id, ownerId, name, websiteUrl, kind: 'evm', address, valuationMode: 'detailed', source: 'manual',
  totalValueUsd: null, totalObservedAt: null, observationId: null, detailComplete: false,
  stale: false, archived: false, version: 1
});

async function openAccounts(page: Page, accounts: Account[]) {
  const data: PortfolioData = {
    accounts, positions: [], observations: [], instruments: [], quotes: [], snapshots: [],
    settings: { timezone: 'UTC', observationStartedAt: null }
  };
  await page.goto('/accounts');
  await page.evaluate(state => sessionStorage.setItem('portfolio-demo', JSON.stringify({ state, version: 1 })), data);
  await page.reload();
}

test('uses the full address to color wallet icons with matching prefixes', async ({ page }, testInfo) => {
  await openAccounts(page, [
    wallet('00000000-0000-4000-8000-000000000002', `0x6a${'1'.repeat(38)}`, 'Travel wallet'),
    wallet('00000000-0000-4000-8000-000000000003', `0x6a${'2'.repeat(38)}`, 'Savings wallet'),
    wallet('00000000-0000-4000-8000-000000000004', `0x45${'3'.repeat(38)}`, 'Everyday wallet'),
    wallet('00000000-0000-4000-8000-000000000005', `0x12${'4'.repeat(38)}`, 'Hardware wallet')
  ]);
  const icons = page.locator('.account-row .wallet-icon');
  await expect(icons).toHaveCount(4);
  // Find the two wallets that share a prefix by name, whatever order the list uses.
  const icon = (name: string) => page.locator('.account-row', { hasText: name }).locator('.wallet-icon');
  await expect(icon('Travel wallet')).toHaveText('6A');
  await expect(icon('Savings wallet')).toHaveText('6A');
  const background = (name: string) => icon(name).evaluate(node => getComputedStyle(node).backgroundColor);
  expect(await background('Travel wallet')).not.toBe(await background('Savings wallet'));
  const colors = await icons.evaluateAll(nodes => nodes.map(node => getComputedStyle(node).backgroundColor));
  await page.screenshot({ path: testInfo.outputPath('wallet-icons.png'), fullPage: true });
  await page.reload();
  // evaluateAll does not wait, so let the list render again first.
  await expect(icons).toHaveCount(4);
  expect(await icons.evaluateAll(nodes => nodes.map(node => getComputedStyle(node).backgroundColor))).toEqual(colors);
});

test('shows the wallet icon when its website icon fails to load, in the list and the form preview', async ({ page }) => {
  await page.route('https://icons.duckduckgo.com/**', route => route.abort());
  await page.route('https://t1.gstatic.com/**', route => route.abort());
  await openAccounts(page, [wallet('00000000-0000-4000-8000-000000000002', `0xab${'5'.repeat(38)}`, 'Travel wallet', 'https://wallet.invalid')]);
  const icon = page.locator('.account-row .entity-icon');
  await expect(icon).toHaveClass(/wallet-icon/);
  await expect(icon).toHaveText('AB');
  const color = await icon.evaluate(node => getComputedStyle(node).backgroundColor);
  await page.getByRole('button', { name: 'Actions for Travel wallet' }).click();
  await page.getByRole('menuitem', { name: 'Edit', exact: true }).click();
  const preview = page.locator('.website-icon-field .entity-icon');
  await expect(preview).toHaveText('AB');
  expect(await preview.evaluate(node => getComputedStyle(node).backgroundColor)).toBe(color);
});
