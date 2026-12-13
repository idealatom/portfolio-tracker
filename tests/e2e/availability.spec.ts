import { expect, test } from '@playwright/test';
import type { PortfolioData, Position, Quote } from '../../src/lib/domain/types';
import { openAssetFilters } from './filters';

const now = '2026-10-27T12:00:00.000Z';
const ownerId = '00000000-0000-4000-8000-000000000001';
const accountId = '00000000-0000-4000-8000-000000000002';

test.beforeEach(async ({ page }) => {
  await page.clock.install({ time: new Date(now) });
  const account: PortfolioData['accounts'][number] = { id: accountId, ownerId, name: 'Broker', kind: 'broker', address: null, valuationMode: 'detailed', source: 'manual', totalValueUsd: null, totalObservedAt: null, observationId: null, detailComplete: false, stale: false, archived: false, version: 1 };
  const base: Position = { id: '', ownerId, accountId, instrumentId: null, name: '', assetType: 'other', kind: 'standard', direction: 'asset', quantity: null, valuationMode: 'manual_total', currency: 'USD', manualUnitPrice: null, manualTotalValue: '100', chainId: null, protocol: null, pool: null, observedAt: now, priceObservedAt: now, observationId: null, source: 'manual', stale: false, note: '', unlockAt: null, withdrawalRestriction: '', closed: false, version: 1 };
  const data: PortfolioData = {
    accounts: [account, { ...account, id: 'wallet', name: 'Wallet', kind: 'evm', address: `0x${'1'.repeat(40)}`, valuationMode: 'account_total', totalValueUsd: '100', totalObservedAt: now }, { ...account, id: 'archived', name: 'Archived broker', archived: true }],
    positions: [
      { ...base, id: '00000000-0000-4000-8000-000000000010', name: 'Available cash', assetType: 'cash', quantity: '500', valuationMode: 'fx', manualTotalValue: null },
      { ...base, id: '00000000-0000-4000-8000-000000000011', name: 'Listed locked stock', assetType: 'equity', quantity: '10', valuationMode: 'manual_price', manualUnitPrice: '20', manualTotalValue: null, entryPrice: '10', feePercent: '1', profitFeePercent: '20', locked: true, unlockAt: '2026-10-30T00:00:00.000Z' },
      { ...base, id: '00000000-0000-4000-8000-000000000012', name: 'Unknown-date venture', assetType: 'private', manualTotalValue: '35000', locked: true },
      { ...base, id: '00000000-0000-4000-8000-000000000013', name: 'Expired lock', locked: true, unlockAt: '2026-10-26T00:00:00.000Z' },
      { ...base, id: '00000000-0000-4000-8000-000000000014', name: 'Closed lock', locked: true, closed: true },
      { ...base, id: '00000000-0000-4000-8000-000000000015', name: 'Archived lock', locked: true, accountId: 'archived' }
    ], instruments: [], quotes: [], observations: [], snapshots: [], settings: { timezone: 'UTC', observationStartedAt: now }
  };
  await page.goto('/');
  await page.evaluate(state => sessionStorage.setItem('portfolio-demo', JSON.stringify({ state, version: 1 })), data);
  await page.reload();
});

test('shows an honest availability split and sorted locks that open the existing asset details', async ({ page }, testInfo) => {
  const chart = page.locator('section').filter({ has: page.getByRole('heading', { name: 'Asset availability', exact: true }) });
  await expect(chart.getByRole('img')).toBeVisible();
  await expect(chart.locator('.allocation-row').filter({ hasText: 'Available' })).toContainText('$600.00');
  await expect(chart.locator('.allocation-row').filter({ hasText: 'Locked' })).toContainText('$35,179.00');
  await expect(chart.locator('.allocation-row').filter({ hasText: 'Unknown availability' })).toContainText('$100.00');
  const locks = page.getByRole('region', { name: 'Locked assets', exact: true });
  await expect(locks.getByRole('button')).toHaveCount(2);
  await expect(locks.getByRole('button').first()).toContainText('Listed locked stock');
  await expect(locks.getByRole('button').first()).toContainText('3 days left');
  await expect(locks.getByRole('button').last()).toContainText('Unlock date unknown');
  await expect(locks.getByRole('button').first()).toContainText('ROI +79%');
  await expect(locks.getByRole('button').last()).not.toContainText('ROI');
  await page.screenshot({ path: testInfo.outputPath('availability.png'), fullPage: true });
  await chart.screenshot({ path: testInfo.outputPath('availability-chart.png'), scale: 'css' });
  await locks.screenshot({ path: testInfo.outputPath('availability-locks.png') });
  await locks.getByRole('button').first().click();
  await expect(page.getByRole('dialog')).toContainText('Invested');
  await expect(page.getByRole('dialog')).toContainText('$100.00');
});

test('shows the last market quote fetch beside Refresh prices and keeps it after a no-op refresh', async ({ page }, testInfo) => {
  const heading = page.locator('.overview-heading');
  await expect(heading.getByText('No price updates yet', { exact: true })).toBeVisible();
  const latest = '2026-10-27T10:00:00.000Z';
  const quote: Quote = { id: 'stock', instrumentId: 'stock', currency: 'USD', price: '20', kind: 'close', source: 'fixture', observedAt: '2026-10-26T17:00:00.000Z', fetchedAt: latest, dataDate: null, stale: false };
  const quotes: Quote[] = [
    quote,
    { ...quote, id: 'older', instrumentId: 'older', fetchedAt: '2026-10-27T09:00:00.000Z' },
    { ...quote, id: 'fx', instrumentId: null, kind: 'fx', currency: 'EUR', fetchedAt: now }
  ];
  await page.evaluate(quotes => {
    const saved = JSON.parse(sessionStorage.getItem('portfolio-demo')!);
    saved.state.quotes = quotes;
    sessionStorage.setItem('portfolio-demo', JSON.stringify(saved));
  }, quotes);
  await page.reload();
  const updated = heading.locator('time');
  await expect(updated).toHaveAttribute('datetime', latest);
  await expect(updated).toHaveText('2 hours ago');
  await expect(updated).toHaveAccessibleDescription(/Oct 27, 2026.*10:00/);
  await heading.screenshot({ path: testInfo.outputPath('price-update.png'), animations: 'disabled', scale: 'css' });
  await heading.getByRole('button', { name: 'Refresh prices', exact: true }).click();
  await expect(page.getByText(/^Demo mode uses manual values/)).toBeVisible();
  await expect(updated).toHaveAttribute('datetime', latest);
});

test('shows the unlock date in Assets and the days left in the tooltip', async ({ page }, testInfo) => {
  await page.goto('/assets');
  const lock = (name: string) => page.locator('.asset-row:visible, .mobile-asset:visible').filter({ hasText: name }).locator('.position-availability');
  const dated = lock('Listed locked stock');
  await expect(dated).toHaveText('Locked until Oct 30, 2026');
  await expect(lock('Unknown-date venture')).toHaveText('Locked');
  await expect(dated).toHaveAccessibleDescription('Locked until Oct 30, 2026 (3 days left)');
  await expect(lock('Unknown-date venture')).toHaveAccessibleDescription('Locked — date unknown');
  await dated.hover();
  await expect(page.locator('.hint:popover-open')).toHaveText('Locked until Oct 30, 2026 (3 days left)');
  await page.screenshot({ path: testInfo.outputPath('locked-tooltip.png'), animations: 'disabled', scale: 'css' });
});

test('asset details break exit commissions down step by step and open the owning account', async ({ page }) => {
  await page.goto('/assets');
  await page.locator('.asset-name-button:visible, .mobile-asset-title:visible').filter({ hasText: 'Listed locked stock' }).click();
  const dialog = page.getByRole('dialog');
  const rows = dialog.getByRole('region', { name: 'Investment', exact: true }).locator('dl > div');
  await expect(rows).toHaveText([/^Value before commissions\s*\$200\.00$/, /^Profit commission\s*20% of gain\s*−\$20\.00$/, /^General commission\s*1% of invested\s*−\$1\.00$/, /^Net proceeds\s*\$179\.00$/, /^Invested\s*10 × \$10\.00 entry price\s*−\$100\.00$/, /^Net profit \/ loss\s*\+\$79\.00\s*\+79%$/]);
  await dialog.getByRole('button', { name: 'Open account Broker', exact: true }).click();
  await expect(page.getByRole('dialog').getByRole('heading', { name: 'Broker', exact: true })).toBeVisible();
  await expect(page.getByRole('dialog')).toContainText('Account value');
});

test('creates a private allocation without a ticker and persists it after reload', async ({ page }) => {
  await page.goto('/assets');
  await page.getByRole('button', { name: 'Add asset', exact: false }).first().click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('radio', { name: 'Private', exact: true }).check();
  await dialog.getByLabel('Asset name', { exact: true }).fill('New venture allocation');
  await dialog.getByLabel('Total value (USD)', { exact: false }).fill('3500');
  await expect(dialog.getByRole('combobox', { name: 'Ticker or company', exact: true })).toHaveCount(0);
  await dialog.getByRole('button', { name: 'Add asset', exact: true }).click();
  await expect(dialog).toBeHidden();
  await page.reload();
  await expect(page.locator('.asset-name-button:visible, .mobile-asset-title:visible').filter({ hasText: 'New venture allocation' })).toBeVisible();
  const saved = await page.evaluate(() => JSON.parse(sessionStorage.getItem('portfolio-demo')!).state.positions.find((p: Position) => p.name === 'New venture allocation'));
  expect(saved).toMatchObject({ assetType: 'private', quantity: null, manualTotalValue: '3500', instrumentId: null });
});

test('preserves an imported unlock instant when editing only a private investment name', async ({ page }) => {
  await page.evaluate(() => {
    const saved = JSON.parse(sessionStorage.getItem('portfolio-demo')!);
    saved.state.positions.find((p: Position) => p.name === 'Unknown-date venture').unlockAt = '2026-10-30T18:45:00+08:00';
    sessionStorage.setItem('portfolio-demo', JSON.stringify(saved));
  });
  await page.goto('/assets');
  await page.locator('.asset-name-button:visible, .mobile-asset-title:visible').filter({ hasText: 'Unknown-date venture' }).click();
  await page.getByRole('button', { name: 'Edit position', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Asset name', { exact: true }).fill('Renamed private investment');
  await dialog.getByRole('button', { name: 'Save changes', exact: true }).click();
  await expect(dialog).toBeHidden();
  const saved = await page.evaluate(() => JSON.parse(sessionStorage.getItem('portfolio-demo')!).state.positions.find((p: Position) => p.name === 'Renamed private investment'));
  expect(saved).toMatchObject({ assetType: 'private', quantity: null, manualTotalValue: '35000', locked: true, unlockAt: '2026-10-30T18:45:00+08:00' });
});

test('combines lock and private-type filters and clears both', async ({ page }) => {
  await page.goto('/assets');
  await openAssetFilters(page);
  const availability = page.getByRole('combobox', { name: 'Availability', exact: true });
  await availability.fill('Locked');
  await page.getByRole('option', { name: 'Locked', exact: true }).click();
  await availability.press('Escape');
  const types = page.getByRole('combobox', { name: 'Asset class', exact: true });
  await types.fill('Private investments');
  await page.getByRole('option', { name: 'Private investments', exact: true }).click();
  await types.press('Escape');
  const names = page.locator('.asset-name-button:visible, .mobile-asset-title:visible');
  await expect(names).toHaveCount(1);
  await expect(names).toContainText('Unknown-date venture');
  await expect(page.locator('.position-availability:visible svg')).toHaveCount(1);
  await page.getByRole('button', { name: 'Clear', exact: true }).click();
  await expect(names).toHaveCount(4);
});

test('links unknown availability to the wallet holdings behind it', async ({ page }) => {
  await page.evaluate(() => {
    const saved = JSON.parse(sessionStorage.getItem('portfolio-demo')!);
    const template = saved.state.positions[0];
    saved.state.positions.push({ ...template, id: '00000000-0000-4000-8000-000000000016', accountId: 'wallet', name: 'Wallet token', assetType: 'crypto', quantity: null, valuationMode: 'manual_total', manualTotalValue: '40' });
    sessionStorage.setItem('portfolio-demo', JSON.stringify(saved));
  });
  await page.reload();
  const chart = page.locator('section').filter({ has: page.getByRole('heading', { name: 'Asset availability', exact: true }) });
  await chart.locator('.allocation-row').filter({ hasText: 'Unknown availability' }).click();
  await expect(page).toHaveURL(/\/assets\?availability=unknown$/);
  await expect(page.locator('.asset-name-button:visible strong, .mobile-asset:visible .mobile-asset-name strong')).toHaveText(['Wallet token']);
  await openAssetFilters(page);
  await expect(page.getByRole('combobox', { name: 'Availability', exact: true })).toHaveValue('Unknown');
});

test('updates the availability chart, lock list and active filter when a lock expires without reloading', async ({ page }) => {
  await page.evaluate(() => {
    const saved = JSON.parse(sessionStorage.getItem('portfolio-demo')!);
    saved.state.positions.find((p: Position) => p.name === 'Unknown-date venture').unlockAt = '2026-10-27T12:00:30.000Z';
    sessionStorage.setItem('portfolio-demo', JSON.stringify(saved));
  });
  await page.reload();
  const locks = page.getByRole('region', { name: 'Locked assets', exact: true });
  await expect(locks.getByRole('button').first()).toContainText('Unknown-date venture');
  await expect(locks.getByRole('button').first()).toContainText('1 day left');
  await page.goto('/assets');
  await openAssetFilters(page);
  const availability = page.getByRole('combobox', { name: 'Availability', exact: true });
  await availability.fill('Locked');
  await page.getByRole('option', { name: 'Locked', exact: true }).click();
  await availability.press('Escape');
  await expect(page.locator('.asset-name-button:visible, .mobile-asset-title:visible')).toHaveCount(2);
  await page.clock.fastForward(61_000);
  await expect(page.locator('.asset-name-button:visible, .mobile-asset-title:visible')).toHaveCount(1);
  await page.getByRole('link', { name: 'Overview' }).click();
  await expect(locks.getByRole('button')).toHaveCount(1);
  await expect(locks).not.toContainText('Unknown-date venture');
  const chart = page.locator('section').filter({ has: page.getByRole('heading', { name: 'Asset availability', exact: true }) });
  await expect(chart.locator('.allocation-row').filter({ hasText: 'Available' })).toContainText('$35,600.00');
});

test('uses a website favicon for a manual asset and falls back past generic placeholders', async ({ page }) => {
  const svg = (size: number) => `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}"><rect width="${size}" height="${size}" fill="teal"/></svg>`;
  const requests: string[] = [];
  // DuckDuckGo answers unknown sites with a 48 px placeholder and Google with a 16 px globe.
  await page.route('https://icons.duckduckgo.com/**', route => { requests.push(route.request().url()); return route.fulfill({ contentType: 'image/svg+xml', body: svg(48) }); });
  await page.route('https://t1.gstatic.com/**', route => { requests.push(route.request().url()); return route.fulfill({ contentType: 'image/svg+xml', body: svg(route.request().url().includes('ymtc.com') ? 64 : 16) }); });
  await page.goto('/assets');
  const row = page.locator('.asset-row:visible, .mobile-asset:visible').filter({ hasText: 'Unknown-date venture' });
  await expect(row.locator('.entity-icon').first()).toHaveText('UN');
  const edit = async (website: string) => {
    await row.getByRole('button', { name: 'Unknown-date venture' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Edit position', exact: true }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByText('More options', { exact: true }).click();
    await dialog.getByLabel('Website for icon', { exact: true }).fill(website);
    await dialog.getByRole('button', { name: 'Save changes', exact: true }).click();
    await expect(dialog).toBeHidden();
  };
  await edit('https://ymtc.com/en/about?ref=private');
  await expect(row.locator('.asset-icon img').first()).toHaveAttribute('src', 'https://t1.gstatic.com/faviconV2?client=SOCIAL&type=FAVICON&fallback_opts=TYPE,SIZE,URL&size=64&url=http%3A%2F%2Fymtc.com');
  expect(requests.some(url => url === 'https://icons.duckduckgo.com/ip3/ymtc.com.ico')).toBe(true);
  expect(requests.every(url => !url.includes('private') && !url.includes('about'))).toBe(true);
  const saved = await page.evaluate(() => JSON.parse(sessionStorage.getItem('portfolio-demo')!).state.positions.find((p: Position) => p.name === 'Unknown-date venture'));
  expect(saved.websiteUrl).toBe('https://ymtc.com/en/about?ref=private');
  await edit('https://unknown.example');
  await expect(row.locator('.asset-icon img')).toHaveCount(0);
  await expect(row.locator('.entity-icon').first()).toHaveText('UN');
});
