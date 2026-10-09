import { test, expect, type Page } from '@playwright/test';
import type { Instrument, PortfolioData, Position } from '../../src/lib/domain/types.ts';

const ownerId = '00000000-0000-4000-8000-000000000001';
const accountId = '00000000-0000-4000-8000-000000000002';

test.beforeEach(async ({ page }) => {
  const now = new Date().toISOString();
  const instruments: Instrument[] = [
    ['AAPL', 'Apple Inc.', 'NMS', 'equity'], ['VOO', 'Vanguard S&P 500 ETF', 'PCX', 'fund'], ['MISS', 'Missing quote', 'NMS', 'equity']
  ].map(([symbol, name, exchange, assetType]) => ({ id: `yahoo:${symbol}`, name, symbol, exchange, assetType: assetType as Instrument['assetType'], currency: 'USD', quoteUnitFactor: '1', provider: 'yahoo', providerId: symbol, isin: null, chainId: null, contractAddress: null, native: false, iconUrl: null }));
  const data: PortfolioData = {
    accounts: [{ id: accountId, ownerId, name: 'Broker', kind: 'broker', address: null, valuationMode: 'detailed', source: 'manual', totalValueUsd: null, totalObservedAt: null, observationId: null, detailComplete: false, stale: false, archived: false, version: 1 }],
    positions: [], instruments,
    quotes: instruments.slice(0, 2).map(item => ({ id: item.id, instrumentId: item.id, price: '100', currency: 'USD', kind: 'delayed', source: 'Yahoo Finance', observedAt: now, fetchedAt: now, dataDate: null, stale: false })),
    observations: [], snapshots: [], settings: { timezone: 'UTC', observationStartedAt: now }
  };
  data.quotes.push({ id: 'fx:EUR', instrumentId: null, price: '1.25', currency: 'EUR', kind: 'fx', source: 'Frankfurter', observedAt: now, fetchedAt: now, dataDate: now.slice(0, 10), stale: false });
  await page.goto('/assets');
  await page.evaluate(state => sessionStorage.setItem('portfolio-demo', JSON.stringify({ state, version: 1 })), data);
  await page.reload();
});

async function openStockForm(page: Page) {
  await page.getByRole('button', { name: 'Add asset', exact: false }).first().click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('combobox', { name: 'Asset type', exact: true }).fill('Stocks');
  await page.getByRole('option', { name: 'Stocks', exact: true }).click();
  return dialog;
}

test('switching a new liability form to Stocks creates a positive holding', async ({ page }) => {
  await page.getByRole('button', { name: 'Add asset', exact: false }).first().click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('combobox', { name: 'Direction', exact: true }).fill('Liability');
  await page.getByRole('option', { name: 'Liability / debt', exact: true }).click();
  await dialog.getByRole('combobox', { name: 'Asset type', exact: true }).fill('Stocks');
  await page.getByRole('option', { name: 'Stocks', exact: true }).click();
  await dialog.getByRole('combobox', { name: 'Ticker or company' }).fill('AAPL');
  await page.getByRole('option', { name: 'AAPL · Apple Inc. · NMS', exact: true }).click();
  await dialog.getByLabel('Amount', { exact: true }).fill('2');
  await dialog.getByRole('button', { name: 'Add asset', exact: true }).click();
  await expect(dialog).toBeHidden();
  expect(await page.evaluate(() => JSON.parse(sessionStorage.getItem('portfolio-demo')!).state.snapshots.at(-1).valueUsd)).toBe('200');
});

test('searches by company, loads a quote, converts display currency and saves a holding', async ({ page }, testInfo) => {
  const dialog = await openStockForm(page);
  for (const name of ['Asset name', 'Instrument identity', 'Direction', 'Exchange / MIC', 'Quote unit factor', 'Valuation method']) await expect(dialog.getByLabel(name, { exact: true })).toHaveCount(0);
  await dialog.getByRole('combobox', { name: 'Ticker or company' }).fill('Apple');
  await page.getByRole('option', { name: 'AAPL · Apple Inc. · NMS', exact: true }).click();
  await expect(dialog.getByText('Price: $100.00', { exact: true })).toBeVisible();
  await dialog.getByLabel('Amount', { exact: true }).fill('2.5');
  await dialog.getByRole('combobox', { name: 'Currency', exact: true }).fill('EUR');
  await page.getByRole('option', { name: /^EUR ·/ }).click();
  await expect(dialog.getByText('Price: 80.00 EUR', { exact: true })).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('add-stock.png'), fullPage: true });
  await dialog.getByRole('button', { name: 'Add asset', exact: true }).click();
  await expect(dialog).toBeHidden();
  await page.reload();
  await expect(page.getByText('Apple Inc.', { exact: true }).filter({ visible: true }).first()).toBeVisible();
  const saved = await page.evaluate(() => JSON.parse(sessionStorage.getItem('portfolio-demo')!));
  expect(saved.state.positions[0]).toMatchObject({ instrumentId: 'yahoo:AAPL', name: 'Apple Inc.', quantity: '2.5', currency: 'EUR', valuationMode: 'market', manualUnitPrice: null, manualTotalValue: null });
  expect(saved.state.snapshots.at(-1).valueUsd).toBe('250');
  await page.getByText('Apple Inc.', { exact: true }).filter({ visible: true }).first().click();
  await dialog.getByRole('button', { name: 'Edit position', exact: true }).click();
  await expect(dialog.getByRole('combobox', { name: 'Ticker or company' })).toHaveValue('AAPL · Apple Inc. · NMS');
  await dialog.getByLabel('Amount', { exact: true }).fill('3');
  await dialog.getByRole('button', { name: 'Save changes', exact: true }).click();
  await expect(dialog).toBeHidden();
  expect(await page.evaluate(() => JSON.parse(sessionStorage.getItem('portfolio-demo')!).state.snapshots.at(-1).valueUsd)).toBe('300');
});

test('adds an ETF using the same Stocks flow and retains its underlying identity', async ({ page }) => {
  const dialog = await openStockForm(page);
  await dialog.getByRole('combobox', { name: 'Ticker or company' }).fill('VOO');
  await page.getByRole('option', { name: 'VOO · Vanguard S&P 500 ETF · PCX', exact: true }).click();
  await dialog.getByLabel('Amount', { exact: true }).fill('4');
  await dialog.getByRole('button', { name: 'Add asset', exact: true }).click();
  await expect(dialog).toBeHidden();
  expect(await page.evaluate(() => JSON.parse(sessionStorage.getItem('portfolio-demo')!).state.positions[0].assetType)).toBe('fund');
  await page.getByText('Vanguard S&P 500 ETF', { exact: true }).filter({ visible: true }).first().click();
  await dialog.getByRole('button', { name: 'Edit position', exact: true }).click();
  await expect(dialog.getByRole('combobox', { name: 'Asset type', exact: true })).toHaveValue('Stocks');
  await expect(dialog.getByText('Price: $100.00', { exact: true })).toBeVisible();
});

test('a missing quote prevents saving and a later valid selection recovers', async ({ page }) => {
  const dialog = await openStockForm(page);
  await dialog.getByRole('combobox', { name: 'Ticker or company' }).fill('MISS');
  await page.getByRole('option', { name: 'MISS · Missing quote · NMS', exact: true }).click();
  await expect(dialog.getByRole('alert')).toContainText('no quote');
  await expect(dialog.getByRole('button', { name: 'Add asset', exact: true })).toBeDisabled();
  await dialog.getByRole('combobox', { name: 'Ticker or company' }).fill('AAPL');
  await page.getByRole('option', { name: 'AAPL · Apple Inc. · NMS', exact: true }).click();
  await expect(dialog.getByRole('alert')).toHaveCount(0);
  await dialog.getByLabel('Amount', { exact: true }).fill('1');
  await expect(dialog.getByRole('button', { name: 'Add asset', exact: true })).toBeEnabled();
});

test('preserves an existing manual stock until automatic pricing is explicitly selected', async ({ page }) => {
  await page.evaluate(({ ownerId, accountId }) => {
    const saved = JSON.parse(sessionStorage.getItem('portfolio-demo')!);
    const position: Position = { id: crypto.randomUUID(), ownerId, accountId, instrumentId: null, name: 'Old Apple holding', assetType: 'equity', kind: 'standard', direction: 'asset', quantity: '2', valuationMode: 'manual_price', currency: 'USD', manualUnitPrice: '50', manualTotalValue: null, chainId: null, protocol: null, pool: null, observedAt: new Date().toISOString(), priceObservedAt: new Date().toISOString(), observationId: null, source: 'manual', stale: false, note: '', unlockAt: null, withdrawalRestriction: '', closed: false, version: 1 };
    saved.state.positions.push(position);
    sessionStorage.setItem('portfolio-demo', JSON.stringify(saved));
  }, { ownerId, accountId });
  await page.reload();
  await page.getByText('Old Apple holding', { exact: true }).filter({ visible: true }).first().click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('button', { name: 'Edit position', exact: true }).click();
  await expect(dialog.getByLabel('Unit price (USD)', { exact: true })).toHaveValue('50');
  await dialog.getByRole('button', { name: 'Choose a ticker for automatic prices', exact: true }).click();
  await dialog.getByRole('combobox', { name: 'Ticker or company' }).fill('AAPL');
  await page.getByRole('option', { name: 'AAPL · Apple Inc. · NMS', exact: true }).click();
  await expect(dialog.getByLabel('Amount', { exact: true })).toHaveValue('2');
  await dialog.getByRole('button', { name: 'Save changes', exact: true }).click();
  await expect(dialog).toBeHidden();
  expect(await page.evaluate(() => JSON.parse(sessionStorage.getItem('portfolio-demo')!).state.positions[0])).toMatchObject({ instrumentId: 'yahoo:AAPL', valuationMode: 'market', manualUnitPrice: null });
});
