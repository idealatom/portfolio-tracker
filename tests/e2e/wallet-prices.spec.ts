import { test, expect } from '@playwright/test';
import type { Account, PortfolioData, Position } from '../../src/lib/domain/types.ts';

const ownerId = '00000000-0000-4000-8000-000000000001';
const HYPE = 'defillama:999:native';

test.beforeEach(async ({ page }) => {
  const now = new Date().toISOString();
  const wallet = (id: string, name: string, total: string): Account => ({ id, ownerId, name, kind: 'evm', address: `0x${id.slice(-1).repeat(40)}`, valuationMode: 'detailed', source: 'debank', totalValueUsd: total, totalObservedAt: null, observationId: `observation-${id}`, detailComplete: false, stale: false, archived: false, version: 2 });
  const accounts = [wallet('00000000-0000-4000-8000-00000000000a', 'Main wallet', '42000'), wallet('00000000-0000-4000-8000-00000000000b', 'Second wallet', '100.68')];
  const holding = (id: string, account: Account, quantity: string, sourceValueUsd: string): Position => ({
    id, ownerId, accountId: account.id, instrumentId: HYPE, name: 'HYPE', assetType: 'crypto', kind: 'standard', direction: 'asset', quantity, valuationMode: 'market', currency: 'USD',
    manualUnitPrice: null, manualTotalValue: null, sourceValueUsd, chainId: '999', protocol: null, pool: null, observedAt: now, priceObservedAt: null, observationId: account.observationId,
    source: 'debank', stale: false, note: '', unlockAt: null, locked: false, withdrawalRestriction: '', closed: false, version: 1
  });
  const data: PortfolioData = {
    accounts,
    positions: [holding('00000000-0000-4000-8000-000000000021', accounts[0], '572.0123', '41405.11'), holding('00000000-0000-4000-8000-000000000022', accounts[1], '1.3758', '100.68')],
    instruments: [{ id: HYPE, assetType: 'crypto', name: 'HYPE', symbol: 'HYPE', currency: 'USD', quoteUnitFactor: '1', provider: 'defillama', providerId: 'coingecko:hyperliquid', exchange: null, isin: null, chainId: '999', contractAddress: null, native: true, iconUrl: null }],
    quotes: [{ id: HYPE, instrumentId: HYPE, currency: 'USD', price: '72.9', kind: 'delayed', source: 'DefiLlama', observedAt: now, fetchedAt: now, dataDate: null, stale: false }],
    observations: accounts.map(account => ({ id: account.observationId!, ownerId, accountId: account.id, positionId: null, source: 'debank', observedAt: now, fetchedAt: now, sourceAge: 'just now', parserVersion: 'fixture', totalValueUsd: account.totalValueUsd, detailComplete: false, precision: 'rounded', roundingErrorUsd: '0.005' })),
    snapshots: [], settings: { timezone: 'UTC', observationStartedAt: now }
  };
  await page.goto('/assets');
  await page.evaluate(state => sessionStorage.setItem('portfolio-demo', JSON.stringify({ state, version: 1 })), data);
  await page.reload();
});

test('prices the same token in two wallets at one market price and keeps DeBank’s unlisted rest in the wallet total', async ({ page }) => {
  // Both wallets show HYPE at the shared quote, not at DeBank's value ÷ amount from two different syncs.
  await expect(page.getByText('$72.90', { exact: true }).filter({ visible: true })).toHaveCount(2);
  await page.goto('/accounts');
  // 572.0123 × 72.9 = 41,699.70 plus $594.89 DeBank counted beyond its listed rows at the sync.
  // The list reads in whole dollars; the card keeps the cents.
  await expect(page.locator('.account-row').filter({ hasText: 'Main wallet' }).locator('.value-cell strong')).toHaveText('$42,295');
  await page.getByRole('button', { name: 'Main wallet', exact: true }).click();
  const card = page.getByRole('dialog', { name: 'Main wallet' });
  await expect(card.getByText('$42,294.59', { exact: true }).first()).toBeVisible();
  await expect(card.getByText('$594.89 of the account total is not broken down into positions.', { exact: true })).toBeVisible();
  await page.keyboard.press('Escape');
  // A small rest is hidden dust and needs no warning.
  await page.getByRole('button', { name: 'Second wallet', exact: true }).click();
  await expect(page.getByRole('dialog', { name: 'Second wallet' })).toBeVisible();
  await expect(page.getByText('of the account total is not broken down into positions.', { exact: false })).toHaveCount(0);
});

test('names the market price source in the asset details and Settings', async ({ page }) => {
  await page.locator('.asset-name-button:visible, .mobile-asset-title:visible').first().click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByText('Market price · DefiLlama', { exact: true })).toBeVisible();
  await expect(dialog.getByText('Available', { exact: true })).toBeVisible();
  await page.keyboard.press('Escape');
  await page.goto('/settings');
  const crypto = page.getByText('Crypto prices', { exact: true });
  await expect(crypto).toBeVisible();
  await expect(page.getByText('Hourly · DefiLlama', { exact: true })).toBeVisible();
});

test('shows a bundled Bitcoin logo for the DefiLlama instrument used by Bitcoin wallets', async ({ page }) => {
  await page.evaluate(() => {
    const saved: { state: PortfolioData } = JSON.parse(sessionStorage.getItem('portfolio-demo')!);
    const id = 'defillama:bitcoin:native';
    saved.state.instruments = [{ ...saved.state.instruments[0], id, name: 'Bitcoin', symbol: 'BTC',
      providerId: 'coingecko:bitcoin', chainId: null, native: false }];
    saved.state.quotes = [{ ...saved.state.quotes[0], id, instrumentId: id, price: '65000' }];
    saved.state.positions = [{ ...saved.state.positions[0], instrumentId: id, name: 'Bitcoin', quantity: '0.25', chainId: null }];
    sessionStorage.setItem('portfolio-demo', JSON.stringify(saved));
  });
  await page.reload();
  // On phones the icon sits beside the title button, inside the row.
  const bitcoin = page.locator('.asset-name-button:visible, .mobile-asset:visible').filter({ hasText: 'Bitcoin' });
  const icon = bitcoin.locator('.asset-icon img');
  await expect(icon).toHaveAttribute('src', /^data:image\/svg\+xml,/);
  await expect.poll(() => icon.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0);
});

test('identifies CashLens as the source of a synced liability', async ({ page }, testInfo) => {
  await page.evaluate(() => {
    const saved: { state: PortfolioData } = JSON.parse(sessionStorage.getItem('portfolio-demo')!);
    const original = saved.state.positions[0];
    saved.state.positions = [{ ...original, id: '00000000-0000-4000-8000-000000000023', instrumentId: null,
      name: 'ether.fi Cash debt', direction: 'liability', quantity: null, valuationMode: 'manual_total',
      manualTotalValue: '12.5', protocol: 'ether.fi Cash', valueSource: 'etherfi_cashlens' }];
    sessionStorage.setItem('portfolio-demo', JSON.stringify(saved));
  });
  await page.reload();
  await page.locator('.asset-name-button:visible, .mobile-asset-title:visible').filter({ hasText: 'ether.fi Cash debt' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByText('Valuation details', { exact: true }).click();
  await expect(dialog.getByText('ether.fi CashLens · OP Mainnet', { exact: true })).toBeVisible();
  await expect(dialog.getByText('On-chain debt at the last sync', { exact: true })).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('cashlens.png') });
});
