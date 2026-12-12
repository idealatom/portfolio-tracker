import { test, expect, type Page } from '@playwright/test';
import { openAssetFilters } from './filters';
import { newPosition } from '../../src/lib/domain/records.ts';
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
  await dialog.getByRole('radio', { name: 'Stocks', exact: true }).check();
  return dialog;
}

test('shows stock and fund logos for saved tickers and falls back when a logo is missing', async ({ page }, testInfo) => {
  await page.route('https://images.financialmodelingprep.com/symbol/**', route => /\/(AAPL|VOO)\.png$/.test(route.request().url())
    ? route.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24"><rect width="24" height="24" fill="teal"/></svg>' })
    : route.fulfill({ status: 404, body: '' }));
  await page.evaluate(() => {
    const saved = JSON.parse(sessionStorage.getItem('portfolio-demo')!);
    const now = new Date().toISOString();
    const base: Position = { id: '', ownerId: saved.state.accounts[0].ownerId, accountId: saved.state.accounts[0].id, instrumentId: null, name: '', assetType: 'equity', kind: 'standard', direction: 'asset', quantity: '1', valuationMode: 'manual_price', currency: 'USD', manualUnitPrice: '100', manualTotalValue: null, chainId: null, protocol: null, pool: null, observedAt: now, priceObservedAt: now, observationId: null, source: 'manual', stale: false, note: '', unlockAt: null, withdrawalRestriction: '', closed: false, version: 1 };
    saved.state.positions = [
      ...saved.state.instruments.map((instrument: Instrument) => ({ ...base, id: instrument.id, instrumentId: instrument.id, name: instrument.name, assetType: instrument.assetType })),
      { ...base, id: 'private', name: 'Private Apple', privateInstrument: { ...saved.state.instruments[0], id: 'private-apple', provider: null, providerId: null, symbol: ' aapl ' } },
      { ...base, id: 'unlisted', name: 'Unlisted IPO' }
    ];
    sessionStorage.setItem('portfolio-demo', JSON.stringify(saved));
  });
  await page.reload();
  const row = (name: string) => page.locator('.asset-table tbody tr, .mobile-asset').filter({ visible: true }).filter({ has: page.getByText(name, { exact: true }) });
  for (const name of ['Apple Inc.', 'Vanguard S&P 500 ETF', 'Private Apple']) {
    const image = row(name).locator('.asset-icon img');
    await expect(image).toBeVisible();
    await expect(image).toHaveJSProperty('naturalWidth', 24);
  }
  for (const [name, initials] of [['Missing quote', 'MI'], ['Unlisted IPO', 'UN']]) {
    await expect(row(name).locator('.asset-icon img')).toHaveCount(0);
    await expect(row(name).locator('.asset-icon .entity-icon')).toHaveText(initials);
  }
  await page.screenshot({ path: testInfo.outputPath('stock-logos.png'), fullPage: true });
  await row('Apple Inc.').getByText('Apple Inc.', { exact: true }).click();
  await expect(page.getByRole('dialog').locator('.asset-icon img')).toHaveJSProperty('naturalWidth', 24);
});

test('shows per-position ROI in the asset list and updates it without changing the entry price', async ({ page }, testInfo) => {
  await page.evaluate(() => {
    const saved = JSON.parse(sessionStorage.getItem('portfolio-demo')!);
    const now = new Date().toISOString();
    const base: Position = { id: '', ownerId: saved.state.accounts[0].ownerId, accountId: saved.state.accounts[0].id, instrumentId: 'yahoo:AAPL', name: '', assetType: 'equity', kind: 'standard', direction: 'asset', quantity: '10', valuationMode: 'market', currency: 'USD', manualUnitPrice: null, manualTotalValue: null, chainId: null, protocol: null, pool: null, observedAt: now, priceObservedAt: now, observationId: null, source: 'manual', stale: false, note: '', unlockAt: null, withdrawalRestriction: '', closed: false, version: 1 };
    const gbp = { ...saved.state.instruments[0], id: 'yahoo:GBP', currency: 'GBP', symbol: 'GBP', providerId: 'GBP' };
    saved.state.instruments.push(gbp);
    saved.state.quotes.push({ ...saved.state.quotes[0], id: 'quote:gbp', instrumentId: gbp.id, currency: 'GBP' });
    saved.state.positions = [
      { name: 'Growing shares', entryPrice: '80' },
      { name: 'Declining shares', entryPrice: '125' },
      { name: 'Shares with fees', entryPrice: '80', feePercent: '5', profitFeePercent: '20', locked: true },
      { name: 'Unchanged shares', entryPrice: '100' },
      { name: 'Shares without entry' },
      { name: 'Missing cost FX', entryPrice: '80', currency: 'JPY' },
      { name: 'Native currency return', entryPrice: '80', currency: 'GBP', instrumentId: gbp.id }
    ].map(terms => ({ ...base, ...terms, id: crypto.randomUUID() }));
    sessionStorage.setItem('portfolio-demo', JSON.stringify(saved));
  });
  await page.reload();
  const row = (name: string) => page.locator('.asset-table tbody tr, .mobile-asset').filter({ visible: true }).filter({ has: page.getByText(name, { exact: true }) });
  for (const [name, roi] of [['Growing shares', 'ROI +25%'], ['Declining shares', 'ROI -20%'], ['Shares with fees', 'ROI +15%'], ['Unchanged shares', 'ROI 0%'], ['Missing cost FX', 'ROI —'], ['Native currency return', 'ROI +25%']]) await expect(row(name).getByText(roi, { exact: true })).toBeVisible();
  await expect(row('Shares without entry').getByText(/^ROI /)).toHaveCount(0);
  await expect(row('Shares with fees').getByText('Locked', { exact: true })).toBeVisible();
  // Hovering the ROI shows the profit in money right away, in the app's own hint rather than a native title.
  const roi = row('Growing shares').getByText('ROI +25%', { exact: true });
  await roi.hover();
  await expect(page.locator('.hint')).toBeVisible();
  await expect(page.locator('.hint')).toHaveText(/^Net profit \+\S+ on \S+ invested/);
  await expect(roi).toHaveAccessibleDescription(/^Net profit/);
  await page.mouse.move(0, 0);
  await expect(page.locator('.hint')).toBeHidden();
  await page.screenshot({ path: testInfo.outputPath('asset-roi.png'), fullPage: true });
  await page.evaluate(() => {
    const saved = JSON.parse(sessionStorage.getItem('portfolio-demo')!);
    saved.state.quotes.find((quote: { instrumentId: string }) => quote.instrumentId === 'yahoo:AAPL').price = '120';
    sessionStorage.setItem('portfolio-demo', JSON.stringify(saved));
  });
  await page.reload();
  await expect(row('Growing shares').getByText('ROI +50%', { exact: true })).toBeVisible();
  await expect(row('Shares with fees').getByText('ROI +35%', { exact: true })).toBeVisible();
  expect(await page.evaluate(() => JSON.parse(sessionStorage.getItem('portfolio-demo')!).state.positions.find((position: Position) => position.name === 'Growing shares').entryPrice)).toBe('80');
  await page.evaluate(() => {
    const saved = JSON.parse(sessionStorage.getItem('portfolio-demo')!);
    saved.state.accounts[0].archived = true;
    sessionStorage.setItem('portfolio-demo', JSON.stringify(saved));
  });
  await page.reload();
  await openAssetFilters(page);
  await page.getByLabel('Include closed positions', { exact: true }).check();
  await expect(row('Growing shares').getByText('ROI +50%', { exact: true })).toBeVisible();
});

test('tracks an IPO before listing, links a ticker and preserves per-deal fees and availability', async ({ page }, testInfo) => {
  await page.clock.install({ time: new Date('2098-12-31T23:59:30Z') });
  await page.reload();
  await page.getByRole('button', { name: 'Add asset', exact: false }).first().click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('radio', { name: 'Stocks', exact: true }).check();
  await dialog.getByLabel('Asset name', { exact: true }).fill('Example IPO');
  await dialog.getByLabel('Shares', { exact: true }).fill('10');
  await dialog.getByLabel('Entry price per unit').fill('80');
  await dialog.getByText('More options', { exact: true }).click();
  await dialog.getByLabel('General commission (%)').fill('5');
  await dialog.getByLabel('Profit commission (%)').fill('20');
  await dialog.getByRole('radio', { name: 'Locked — date unknown', exact: true }).check();
  await page.screenshot({ path: testInfo.outputPath('ipo-form.png'), fullPage: true });
  await dialog.getByRole('button', { name: 'Add asset', exact: true }).click();
  await expect(dialog).toBeHidden();
  expect(await page.evaluate(() => JSON.parse(sessionStorage.getItem('portfolio-demo')!).state.snapshots.at(-1).valueUsd)).toBe('760');
  await page.reload();
  await page.getByText('Example IPO', { exact: true }).filter({ visible: true }).first().click();
  await expect(dialog.getByText('Locked — date unknown', { exact: true })).toBeVisible();
  await expect(dialog.getByText('Entry price · not yet quoted', { exact: false })).toBeVisible();
  await dialog.getByRole('button', { name: 'Edit position', exact: true }).click();
  await dialog.getByRole('combobox', { name: 'Ticker or company' }).fill('AAPL');
  await page.getByRole('option', { name: 'AAPL · Apple Inc. · NMS', exact: true }).click();
  await dialog.getByRole('button', { name: 'Save changes', exact: true }).click();
  await expect(dialog).toBeHidden();
  const saved = await page.evaluate(() => JSON.parse(sessionStorage.getItem('portfolio-demo')!).state);
  expect(saved.positions[0]).toMatchObject({ assetType: 'equity', instrumentId: 'yahoo:AAPL', locked: true, entryPrice: '80', feePercent: '5', profitFeePercent: '20' });
  expect(saved.snapshots.at(-1).valueUsd).toBe('920');
  await page.getByText('Example IPO', { exact: true }).filter({ visible: true }).first().click();
  await expect(dialog.getByText('$920.00', { exact: true }).first()).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('ipo-details.png'), fullPage: true });
  await dialog.getByRole('button', { name: 'Edit position', exact: true }).click();
  await dialog.getByRole('radio', { name: 'Locked until a date', exact: true }).check();
  await dialog.getByLabel('Unlock date').fill('2099-01-01');
  await dialog.getByRole('button', { name: 'Save changes', exact: true }).click();
  await expect(dialog).toBeHidden();
  await page.getByText('Example IPO', { exact: true }).filter({ visible: true }).first().click();
  await expect(dialog.getByText('Locked until Jan 1, 2099', { exact: false })).toBeVisible();
  await page.clock.fastForward(60_000);
  await expect(dialog.getByText('Available', { exact: true })).toBeVisible();
  await dialog.getByRole('button', { name: 'Edit position', exact: true }).click();
  await dialog.getByRole('button', { name: 'Save changes', exact: true }).click();
  await expect(dialog).toBeHidden();
  expect(await page.evaluate(() => JSON.parse(sessionStorage.getItem('portfolio-demo')!).state.positions[0].unlockAt)).toBe('2099-01-01T00:00:00.000Z');
});

test('preserves the ticker after a failed replacement and clears optional exit commissions', async ({ page }) => {
  const dialog = await openStockForm(page);
  await dialog.getByRole('combobox', { name: 'Ticker or company' }).fill('AAPL');
  await page.getByRole('option', { name: 'AAPL · Apple Inc. · NMS', exact: true }).click();
  await dialog.getByLabel('Shares', { exact: true }).fill('10');
  await dialog.getByLabel('Entry price per unit').fill('80');
  await dialog.getByText('More options', { exact: true }).click();
  await dialog.getByLabel('General commission (%)').fill('5');
  await dialog.getByLabel('Profit commission (%)').fill('20');
  await dialog.getByRole('button', { name: 'Add asset', exact: true }).click();
  await expect(dialog).toBeHidden();
  expect(await page.evaluate(() => JSON.parse(sessionStorage.getItem('portfolio-demo')!).state.snapshots.at(-1).valueUsd)).toBe('920');
  await page.getByText('Apple Inc.', { exact: true }).filter({ visible: true }).first().click();
  await dialog.getByRole('button', { name: 'Edit position', exact: true }).click();
  await dialog.getByRole('combobox', { name: 'Ticker or company' }).fill('MISS');
  await page.getByRole('option', { name: 'MISS · Missing quote · NMS', exact: true }).click();
  await expect(dialog.getByRole('alert')).toContainText('no quote');
  await dialog.getByLabel('General commission (%)').fill('');
  await dialog.getByLabel('Profit commission (%)').fill('');
  await dialog.getByRole('button', { name: 'Save changes', exact: true }).click();
  await expect(dialog).toBeHidden();
  const saved = await page.evaluate(() => JSON.parse(sessionStorage.getItem('portfolio-demo')!).state);
  expect(saved.positions[0]).toMatchObject({ assetType: 'equity', instrumentId: 'yahoo:AAPL', entryPrice: '80' });
  expect(saved.positions[0].feePercent).toBeUndefined();
  expect(saved.positions[0].profitFeePercent).toBeUndefined();
  expect(saved.snapshots.at(-1).valueUsd).toBe('1000');
});

test('edits the fixed general commission without rounding the average entry price', async ({ page }) => {
  const entryPrice = '10.' + '10'.repeat(40);
  await page.evaluate(position => {
    const saved = JSON.parse(sessionStorage.getItem('portfolio-demo')!);
    saved.state.positions = [position];
    sessionStorage.setItem('portfolio-demo', JSON.stringify(saved));
  }, newPosition({
    id: crypto.randomUUID(), ownerId, accountId, name: 'IPO shares', observedAt: new Date().toISOString(),
    assetType: 'equity', instrumentId: 'yahoo:AAPL', valuationMode: 'market', quantity: '79.2', entryPrice,
    feeAmount: '40', profitFeePercent: '20'
  }));
  await page.reload();
  await page.getByText('IPO shares', { exact: true }).filter({ visible: true }).first().click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByText('$10.10', { exact: true })).toBeVisible();
  await dialog.getByRole('button', { name: 'Edit position', exact: true }).click();
  await expect(dialog.getByLabel('Entry price per unit')).toHaveValue('10.1010101');
  await expect(dialog.getByLabel('General commission (%)')).toHaveCount(0);
  const unit = dialog.getByLabel('General commission unit');
  await expect(unit).toHaveValue('feeAmount');
  await unit.selectOption('feePercent');
  await expect(dialog.getByLabel('General commission (%)')).toHaveValue('');
  await dialog.getByLabel('General commission (%)').fill('4');
  await unit.selectOption('feeAmount');
  await expect(dialog.getByLabel('General commission (USD)')).toHaveValue('');
  await dialog.getByLabel('General commission (USD)').fill('50');
  await dialog.getByRole('button', { name: 'Save changes' }).click();
  await expect(dialog).toBeHidden();
  const saved = await page.evaluate(() => JSON.parse(sessionStorage.getItem('portfolio-demo')!).state);
  expect(saved.positions[0].feePercent).toBeUndefined();
  expect(saved.positions[0]).toMatchObject({ entryPrice, feeAmount: '50', profitFeePercent: '20' });
  expect(saved.snapshots.at(-1).valueUsd).toBe('6456');
});

test('preserves entry currency when assigning a non-stock instrument', async ({ page }) => {
  await page.evaluate(() => {
    const saved = JSON.parse(sessionStorage.getItem('portfolio-demo')!);
    const now = new Date().toISOString();
    const instrument = { id: 'crypto:bitcoin', assetType: 'crypto', name: 'Bitcoin', symbol: 'BTC', currency: 'USD', quoteUnitFactor: '1', provider: 'coingecko', providerId: 'bitcoin', exchange: null, isin: null, chainId: null, contractAddress: null, native: false, iconUrl: null };
    saved.state.instruments.push(instrument);
    saved.state.positions = [{ id: crypto.randomUUID(), ownerId: saved.state.accounts[0].ownerId, accountId: saved.state.accounts[0].id, instrumentId: null, privateInstrument: { ...instrument, id: 'private', currency: 'EUR' }, name: 'Private crypto', assetType: 'crypto', kind: 'standard', direction: 'asset', quantity: '2', valuationMode: 'manual_price', currency: 'EUR', manualUnitPrice: '150', manualTotalValue: null, chainId: null, protocol: null, pool: null, observedAt: now, priceObservedAt: now, observationId: null, source: 'manual', stale: false, note: '', unlockAt: null, withdrawalRestriction: '', closed: false, version: 1, entryPrice: '100', feePercent: '5', profitFeePercent: '20' }];
    sessionStorage.setItem('portfolio-demo', JSON.stringify(saved));
  });
  await page.reload();
  await page.getByText('Private crypto', { exact: true }).filter({ visible: true }).first().click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('button', { name: 'Edit position', exact: true }).click();
  await dialog.getByRole('combobox', { name: 'Coin', exact: true }).fill('Bitcoin');
  await page.getByRole('option', { name: 'Bitcoin · BTC · coingecko', exact: true }).click();
  await dialog.getByRole('button', { name: 'Save changes', exact: true }).click();
  await expect(dialog).toBeHidden();
  const saved = await page.evaluate(() => JSON.parse(sessionStorage.getItem('portfolio-demo')!).state);
  expect(saved.positions[0]).toMatchObject({ instrumentId: 'crypto:bitcoin', currency: 'EUR', entryPrice: '100', feePercent: '5', profitFeePercent: '20' });
  expect(saved.snapshots.at(-1).valueUsd).toBe('337.5');
});

test('supports unknown-date locks and clearing availability on an ordinary cash asset', async ({ page }) => {
  await page.getByRole('button', { name: 'Add asset', exact: false }).first().click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Asset name', { exact: true }).fill('Restricted cash');
  await dialog.getByLabel('Balance').fill('500');
  await dialog.getByText('More options', { exact: true }).click();
  await dialog.getByRole('radio', { name: 'Locked — date unknown', exact: true }).check();
  await dialog.getByRole('button', { name: 'Add asset', exact: true }).click();
  await expect(dialog).toBeHidden();
  await page.getByText('Restricted cash', { exact: true }).filter({ visible: true }).first().click();
  await expect(dialog.getByText('Locked — date unknown', { exact: true })).toBeVisible();
  await dialog.getByRole('button', { name: 'Edit position', exact: true }).click();
  await dialog.getByRole('radio', { name: 'Available', exact: true }).check();
  await dialog.getByRole('button', { name: 'Save changes', exact: true }).click();
  await expect(dialog).toBeHidden();
  const saved = await page.evaluate(() => JSON.parse(sessionStorage.getItem('portfolio-demo')!).state);
  expect(saved.positions[0]).toMatchObject({ locked: false, unlockAt: null });
  expect(saved.snapshots.at(-1).valueUsd).toBe('500');
});

test('shows IPO share prices in currency units when the provider quotes in pence', async ({ page }) => {
  await page.evaluate(() => {
    const saved = JSON.parse(sessionStorage.getItem('portfolio-demo')!);
    const now = new Date().toISOString();
    saved.state.instruments[0].quoteUnitFactor = '0.01';
    saved.state.quotes[0].price = '10000';
    saved.state.positions = [{ id: 'p', ownerId: saved.state.accounts[0].ownerId, accountId: saved.state.accounts[0].id, instrumentId: 'yahoo:AAPL', name: 'Pence IPO', assetType: 'equity', kind: 'standard', direction: 'asset', quantity: '10', valuationMode: 'market', currency: 'USD', manualUnitPrice: null, manualTotalValue: null, chainId: null, protocol: null, pool: null, observedAt: now, priceObservedAt: now, observationId: null, source: 'manual', stale: false, note: '', unlockAt: null, withdrawalRestriction: '', closed: false, version: 1, entryPrice: '80', feePercent: '5', profitFeePercent: '20' }];
    sessionStorage.setItem('portfolio-demo', JSON.stringify(saved));
  });
  await page.reload();
  await page.getByText('Pence IPO', { exact: true }).filter({ visible: true }).first().click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByText('$100.00', { exact: true })).toBeVisible();
  await expect(dialog.getByText('$920.00', { exact: true }).first()).toBeVisible();
});

test('switching a new liability form to Stocks creates a positive holding', async ({ page }) => {
  await page.getByRole('button', { name: 'Add asset', exact: false }).first().click();
  const dialog = page.getByRole('dialog');
  await dialog.getByText('More options', { exact: true }).click();
  await dialog.getByLabel('This is a debt or liability', { exact: false }).check();
  await dialog.getByRole('radio', { name: 'Stocks', exact: true }).check();
  await dialog.getByRole('combobox', { name: 'Ticker or company' }).fill('AAPL');
  await page.getByRole('option', { name: 'AAPL · Apple Inc. · NMS', exact: true }).click();
  await dialog.getByLabel('Shares', { exact: true }).fill('2');
  await dialog.getByRole('button', { name: 'Add asset', exact: true }).click();
  await expect(dialog).toBeHidden();
  expect(await page.evaluate(() => JSON.parse(sessionStorage.getItem('portfolio-demo')!).state.snapshots.at(-1).valueUsd)).toBe('200');
});

test('searches by company, loads a quote, converts display currency and saves a holding', async ({ page }, testInfo) => {
  const dialog = await openStockForm(page);
  for (const name of ['Instrument identity', 'Direction', 'Exchange / MIC', 'Quote unit factor', 'Valuation method']) await expect(dialog.getByLabel(name, { exact: true })).toHaveCount(0);
  await dialog.getByRole('combobox', { name: 'Ticker or company' }).fill('Apple');
  await page.getByRole('option', { name: 'AAPL · Apple Inc. · NMS', exact: true }).click();
  await expect(dialog.getByText('Price: $100.00', { exact: true })).toBeVisible();
  await dialog.getByLabel('Shares', { exact: true }).fill('2.5');
  await dialog.getByText('More options', { exact: true }).click();
  await dialog.getByRole('combobox', { name: 'Currency', exact: true }).fill('EUR');
  await page.getByRole('option', { name: /^EUR ·/ }).click();
  await expect(dialog.getByText('Price: €80.00', { exact: true })).toBeVisible();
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
  await dialog.getByLabel('Shares', { exact: true }).fill('3');
  await dialog.getByRole('button', { name: 'Save changes', exact: true }).click();
  await expect(dialog).toBeHidden();
  expect(await page.evaluate(() => JSON.parse(sessionStorage.getItem('portfolio-demo')!).state.snapshots.at(-1).valueUsd)).toBe('300');
});

test('adds an ETF using the same Stocks flow and retains its underlying identity', async ({ page }) => {
  const dialog = await openStockForm(page);
  await dialog.getByRole('combobox', { name: 'Ticker or company' }).fill('VOO');
  await page.getByRole('option', { name: 'VOO · Vanguard S&P 500 ETF · PCX', exact: true }).click();
  await dialog.getByLabel('Shares', { exact: true }).fill('4');
  await dialog.getByRole('button', { name: 'Add asset', exact: true }).click();
  await expect(dialog).toBeHidden();
  expect(await page.evaluate(() => JSON.parse(sessionStorage.getItem('portfolio-demo')!).state.positions[0].assetType)).toBe('fund');
  await page.getByText('Vanguard S&P 500 ETF', { exact: true }).filter({ visible: true }).first().click();
  await dialog.getByRole('button', { name: 'Edit position', exact: true }).click();
  await expect(dialog.getByRole('radio', { name: 'Stocks', exact: true })).toBeChecked();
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
  await dialog.getByLabel('Shares', { exact: true }).fill('1');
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
  await expect(dialog.getByLabel('Shares', { exact: true })).toHaveValue('2');
  await dialog.getByRole('button', { name: 'Save changes', exact: true }).click();
  await expect(dialog).toBeHidden();
  expect(await page.evaluate(() => JSON.parse(sessionStorage.getItem('portfolio-demo')!).state.positions[0])).toMatchObject({ instrumentId: 'yahoo:AAPL', valuationMode: 'market', manualUnitPrice: null });
});

test('a phone row shows the holding beside the name and the worth on the right, and opens from anywhere on it', async ({ page }) => {
  test.skip(page.viewportSize()!.width > 680, 'Wider screens list assets in a table.');
  await page.evaluate(() => {
    const saved = JSON.parse(sessionStorage.getItem('portfolio-demo')!);
    const now = new Date().toISOString();
    saved.state.positions = [{ id: crypto.randomUUID(), ownerId: saved.state.accounts[0].ownerId, accountId: saved.state.accounts[0].id, instrumentId: 'yahoo:AAPL', name: 'Growing shares', assetType: 'equity', kind: 'standard', direction: 'asset', quantity: '10', valuationMode: 'market', currency: 'USD', manualUnitPrice: null, manualTotalValue: null, chainId: null, protocol: null, pool: null, observedAt: now, priceObservedAt: now, observationId: null, source: 'manual', stale: false, note: '', unlockAt: null, withdrawalRestriction: '', closed: false, version: 1, entryPrice: '80' }];
    sessionStorage.setItem('portfolio-demo', JSON.stringify(saved));
  });
  await page.reload();
  const row = page.locator('.mobile-asset').filter({ hasText: 'Growing shares' });
  await expect(row.locator('.mobile-asset-name')).toContainText(/10 × \$100/);
  await expect(row.locator('.number')).toContainText('ROI +25%');
  await expect(row.locator('.number')).not.toContainText('×');
  await row.locator('.number').click();
  await expect(page.getByRole('dialog')).toContainText('Growing shares');
});
