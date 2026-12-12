import { test, expect, type Page } from '@playwright/test';
import { openAssetFilters } from './filters';
import { checkAssetSort, sortAssets } from './sort';
import { chooseAccountAction } from './account-actions';
import type { PortfolioData, Position } from '../../src/lib/domain/types.ts';

/** Preferences save on change; in demo mode they land in session storage. */
function storedSettings(page: Page) {
  return page.evaluate(() => (JSON.parse(sessionStorage.getItem('portfolio-demo')!) as { state: PortfolioData }).state.settings);
}

function allocationPanel(page: Page, name: string) {
  return page.locator('.allocation-panel').filter({ has: page.getByRole('heading', { name, exact: true }) });
}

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
  await openAssetFilters(page);
  await page.getByLabel('Hide values below $1', { exact: true }).uncheck();
});

test('clears search and filters from an empty result while keeping the small-balance preference after reload', async ({ page }) => {
  await expect(page.getByRole('button', { name: 'Clear', exact: true })).toHaveCount(0);
  await openAssetFilters(page);
  await page.getByLabel('Hide values below $1', { exact: true }).check();
  await openAssetFilters(page);
  const types = page.getByRole('combobox', { name: 'Asset class', exact: true });
  await types.fill('Cash');
  await page.getByRole('option', { name: 'Cash & equivalents', exact: true }).click();
  await types.press('Escape');
  await page.getByRole('searchbox', { name: 'Search assets' }).fill('not-a-holding');
  await expect(page.getByText('No matching assets', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Clear filters', exact: true }).click();
  await expect(page.locator('.asset-name-button:visible, .mobile-asset-title:visible')).toHaveCount(5);
  await expect(page.getByRole('searchbox', { name: 'Search assets' })).toHaveValue('');
  await expect(types).toHaveValue('');
  await page.reload();
  await openAssetFilters(page);
  await expect(page.getByLabel('Hide values below $1', { exact: true })).toBeChecked();
});

test('collapsed controls show both selected classes and preserve the view via the sidebar', async ({ page }, testInfo) => {
  const classes = page.getByRole('combobox', { name: 'Asset class', exact: true });
  for (const label of ['Crypto', 'Stocks']) {
    await classes.fill(label);
    await page.getByRole('option', { name: label, exact: true }).click();
  }
  await classes.press('Escape');
  const toggle = page.getByRole('button', { name: /^Filters(?: · \d+)?$/ });
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  await page.screenshot({ path: testInfo.outputPath('filters-open.png') });
  await toggle.click();
  await expect(classes).toBeHidden();
  await page.getByRole('link', { name: 'Assets', exact: true }).click();
  await expect(page).toHaveURL(/class=crypto&class=equity/);
  await expect(page.getByRole('button', { name: 'Remove Class · Crypto' })).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('filters-closed.png') });
  await page.getByRole('button', { name: 'Remove Class · Stocks' }).click();
  await expect(page).toHaveURL(/class=crypto$/);
  await expect(page.getByRole('button', { name: 'Remove Class · Crypto' })).toBeVisible();
});

test('chips appear only while the panel is folded and Clear keeps the sort from the headings', async ({ page }) => {
  await sortAssets(page, 'Asset');
  await expect(page).toHaveURL(/sort=name/);
  const group = page.getByRole('combobox', { name: 'Group by', exact: true });
  await group.fill('Account');
  await page.getByRole('option', { name: 'Account', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Remove Group · Account' })).toHaveCount(0);
  const toggle = page.getByRole('button', { name: /^Filters(?: · \d+)?$/ });
  await expect(toggle).toHaveAccessibleName('Filters · 1');
  await toggle.click();
  await expect(page.getByRole('button', { name: 'Remove Group · Account' })).toBeVisible();
  await expect(page.getByRole('button', { name: /^Remove Sort/ })).toHaveCount(0);
  await page.getByRole('button', { name: 'Clear', exact: true }).click();
  await expect(page).not.toHaveURL(/group=/);
  await expect(page).toHaveURL(/sort=name/);
  await expect(toggle).toBeFocused();
});

test('table settings open above an account dialog and change its columns', async ({ page }) => {
  await page.getByRole('button', { name: 'Open account Wallet', exact: true }).filter({ visible: true }).first().click();
  const dialog = page.getByRole('dialog', { name: 'Wallet' });
  await dialog.getByRole('button', { name: 'Table settings' }).click();
  // A menu left behind the dialog cannot take the click.
  const share = page.getByLabel('Share', { exact: true });
  await share.uncheck();
  await expect(share).not.toBeChecked();
  await page.keyboard.press('Escape');
  await expect(dialog).toBeVisible();
  await expect(dialog.locator('.share:visible')).toHaveCount(0);
});

test('values read in whole dollars and give the exact amount on hover', async ({ page }) => {
  await page.evaluate(() => {
    const saved = JSON.parse(sessionStorage.getItem('portfolio-demo')!);
    saved.state.positions.find((position: { name: string }) => position.name === 'Gamma medium').manualTotalValue = '20.46';
    sessionStorage.setItem('portfolio-demo', JSON.stringify(saved));
  });
  await page.reload();
  const value = page.locator('.asset-table tbody tr, .mobile-asset').filter({ visible: true }).filter({ hasText: 'Gamma medium' }).locator('.rounded');
  await expect(value).toHaveText('$20');
  await expect(value).toHaveAccessibleDescription('Exact: 20.46');
});

test('group totals keep holdings hidden below $1', async ({ page }) => {
  const group = page.getByRole('combobox', { name: 'Group by', exact: true });
  await group.fill('Account');
  await page.getByRole('option', { name: 'Account', exact: true }).click();
  const heading = page.locator('.asset-group:visible, .mobile-asset-group:visible').first();
  const total = await heading.textContent() ?? '';
  expect(total).toContain('$120');
  await page.getByLabel('Hide values below $1', { exact: true }).check();
  await expect(page.getByText('Alpha dust', { exact: true }).filter({ visible: true })).toHaveCount(0);
  await expect(heading).toHaveText(total);
});

for (const afterPoll of [false, true]) test(`wallet sync problems and token price checks are visible ${afterPoll ? 'after an empty poll' : 'immediately'}`, async ({ page }, testInfo) => {
  await page.goto('/accounts');
  await page.evaluate(afterPoll => {
    const saved = JSON.parse(sessionStorage.getItem('portfolio-demo')!);
    const accountId = saved.state.accounts[0].id;
    const problem = { source: 'debank', accountId, code: 'details_incomplete' };
    saved.refresh = { status: afterPoll ? 'success' : 'partial', errors: afterPoll ? [] : [problem],
      accountErrors: [{ source: 'crypto', accountId, code: 'market_price_mismatch', symbol: 'ETH' },
        { source: 'crypto', accountId, code: 'price_mismatch', symbol: 'USDC' }, problem] };
    sessionStorage.setItem('portfolio-demo', JSON.stringify(saved));
  }, afterPoll);
  await page.reload();
  await page.getByRole('button', { name: 'Wallet', exact: true }).click();
  const card = page.getByRole('dialog', { name: 'Wallet' });
  await expect(card.locator('.status-badge')).toHaveText('Partial breakdown');
  await expect(card.getByText(/ETH.*market price is still used/)).toBeVisible();
  await expect(card.getByText(/USDC.*keeps its DeBank value/)).toBeVisible();
  if (afterPoll) await page.screenshot({ path: testInfo.outputPath('wallet-checks.png') });
});

test('DeBank sync explains a cooldown, preserves its retry time after reload and acknowledges a click', async ({ page }) => {
  await page.goto('/accounts');
  const card = page.getByRole('dialog', { name: 'Wallet' });
  const lastSync = card.locator('.account-checked');
  await page.getByRole('button', { name: 'Wallet', exact: true }).click();
  await expect(lastSync).toBeVisible();
  await page.evaluate(() => {
    const saved = JSON.parse(sessionStorage.getItem('portfolio-demo')!);
    saved.refresh = { status: 'success', errors: [], accountErrors: [{ source: 'debank', accountId: saved.state.accounts[0].id, code: 'frequency', retryAfter: '2026-10-10T00:46:00Z' }], nextAvailableAt: '2026-10-09T19:32:00Z' };
    sessionStorage.setItem('portfolio-demo', JSON.stringify(saved));
  });
  await page.reload();
  // A scheduled wait is explained, not flagged, and the code itself never shows.
  const row = page.locator('.account-row').filter({ has: page.getByRole('button', { name: 'Wallet', exact: true }) });
  await expect(row).not.toContainText('frequency');
  await page.getByRole('button', { name: 'Wallet', exact: true }).click();
  await expect(card).not.toContainText(/Manual sync has no fixed cooldown/);
  await expect(card).toContainText(/Next automatic sync: Oct 10, 2026(?:,| at) 00:46/);
  // The wallet's own warning stays; the wait adds none of its own.
  await expect(card.locator('.status-badge')).toHaveText('Partial breakdown');
  const before = await lastSync.innerText();
  await chooseAccountAction(card, 'Sync DeBank');
  await expect(page.getByRole('status').filter({ hasText: 'Demo mode uses manual values' })).toBeVisible();
  await expect(lastSync).toHaveText(before);
});

test('DeBank distinguishes a current cooldown from retained wallet warnings', async ({ page }) => {
  await page.goto('/accounts');
  const card = page.getByRole('dialog', { name: 'Wallet' });
  for (const globalCooldown of [true, false]) {
    await page.evaluate((globalCooldown) => {
      const saved = JSON.parse(sessionStorage.getItem('portfolio-demo')!);
      saved.refresh = {
        status: 'deferred', nextAvailableAt: '2026-10-10T00:47:00Z',
        errors: globalCooldown ? [] : [{ source: 'debank', accountId: 'another-wallet', code: 'frequency' }],
        accountErrors: [{ source: 'debank', accountId: saved.state.accounts[0].id, code: 'source_stale', retryAfter: '2026-10-10T00:46:00Z' }]
      };
      sessionStorage.setItem('portfolio-demo', JSON.stringify(saved));
    }, globalCooldown);
    await page.reload();
    await page.getByRole('button', { name: 'Wallet', exact: true }).click();
    await expect(card.locator('.status-badge')).toHaveText(globalCooldown ? 'Sync deferred' : 'Sync failed');
    await expect(card.locator('.status-badge')).toHaveClass(/warning/);
    await expect(card).toContainText(/DeBank returned data older than 5 minutes/);
    await expect(card).toContainText(globalCooldown ? /Next attempt after:.*00:47/ : /Retry after:.*00:46/);
  }
});

test('sorts values numerically, toggles groups and hides dust without hiding debts or unknown values', async ({ page }) => {
  const names = page.locator('.asset-name-button:visible strong, .mobile-asset:visible .mobile-asset-name strong');
  await expect(names).toHaveText(['Zeta largest', 'Gamma medium', 'Beta one dollar', 'Alpha dust', 'Debt', 'Unknown value']);
  await expect(page.locator('.asset-group, .mobile-asset-group')).toHaveCount(0);
  await sortAssets(page, 'Value (USD)');
  await expect(names).toHaveText(['Debt', 'Alpha dust', 'Beta one dollar', 'Gamma medium', 'Zeta largest', 'Unknown value']);
  await openAssetFilters(page);
  await page.getByLabel('Hide values below $1', { exact: true }).check();
  await expect(names).toHaveText(['Debt', 'Beta one dollar', 'Gamma medium', 'Zeta largest', 'Unknown value']);
  await openAssetFilters(page);
  await page.getByRole('combobox', { name: 'Group by', exact: true }).fill('account');
  await page.getByRole('option', { name: 'Account', exact: true }).click();
  await expect(page.locator('.asset-group:visible, .mobile-asset-group:visible')).toContainText('Wallet');
  await openAssetFilters(page);
  await page.getByRole('combobox', { name: 'Group by', exact: true }).fill('no');
  await page.getByRole('option', { name: 'No grouping', exact: true }).click();
  await expect(page.locator('.asset-group, .mobile-asset-group')).toHaveCount(0);
  await expect(page.getByText('Already in account total', { exact: true })).toHaveCount(0);
  await expect(page.getByText(/Approx\.|Breakdown only/)).toHaveCount(0);
});

test('omits a matching ticker or currency from subtitles while retaining distinct symbols and categories', async ({ page }) => {
  await page.evaluate(() => {
    const saved = JSON.parse(sessionStorage.getItem('portfolio-demo')!);
    saved.state.positions = saved.state.positions.slice(0, 3).map((position: Position, index: number) => ({ ...position, source: 'manual', manualTotalValue: String(30 - index * 10),
      name: ['Aave', ' usd ', 'Apple'][index], assetType: ['crypto', 'cash', 'equity'][index],
      privateInstrument: index === 1 ? undefined : { id: String(index), assetType: index === 0 ? 'crypto' : 'equity', name: index === 0 ? 'WBTC' : 'Apple', symbol: index === 0 ? ' wbtc ' : 'AAPL', currency: 'USD', quoteUnitFactor: '1', provider: index === 0 ? 'coingecko' : null, providerId: index === 0 ? 'wrapped-bitcoin' : null, exchange: index === 0 ? null : 'NASDAQ', isin: null, chainId: null, contractAddress: null, native: false, iconUrl: null }
    }));
    sessionStorage.setItem('portfolio-demo', JSON.stringify(saved));
  });
  await page.reload();
  await expect(page.locator('.asset-name-button:visible strong, .mobile-asset:visible .mobile-asset-name strong')).toHaveText(['WBTC', 'usd', 'Apple']);
  await expect(page.locator('.asset-name-button:visible small, .mobile-asset:visible .mobile-asset-name > small:first-of-type')).toHaveText(['Crypto', 'Cash & equivalents', 'AAPL · Stocks']);
});

test('shows equity and funds as one Stocks filter, group, allocation and historical category', async ({ page }) => {
  await page.evaluate(() => {
    const saved = JSON.parse(sessionStorage.getItem('portfolio-demo')!);
    // A manually tracked wallet valued by its positions, without a DeBank total to reconcile.
    Object.assign(saved.state.accounts[0], { valuationMode: 'detailed', source: 'manual' });
    saved.state.positions = saved.state.positions.slice(0, 3).map((position: Position, index: number) => ({ ...position, source: 'manual', kind: 'standard', assetType: ['equity', 'fund', 'cash'][index], name: ['Company stock', 'Index ETF', 'Cash balance'][index], manualTotalValue: ['120', '80', '40'][index] }));
    saved.state.snapshots = [0, 1].map(index => ({
      id: `snapshot-${index}`, ownerId: saved.state.accounts[0].ownerId, timestamp: new Date(Date.now() - (2 - index) * 3600000).toISOString(), reason: 'manual', idempotencyKey: `snapshot-${index}`, calculationVersion: '1', carryOnly: false, detailed: false,
      valueUsd: index ? '260' : '240', assetsUsd: index ? '260' : '240', liabilitiesUsd: '0', quality: 'complete', valuedCount: 3, totalCount: 3, compositionKey: 'same', latestObservedAt: null, items: [],
      summaries: { accounts: [], categories: [
        { key: 'equity', label: 'equity', valueUsd: index ? '150' : '120', sharePercent: null, missingCount: 0 },
        { key: 'fund', label: 'fund', valueUsd: index ? '70' : '80', sharePercent: null, missingCount: 0 },
        { key: 'cash', label: 'cash', valueUsd: '40', sharePercent: null, missingCount: 0 }
      ] }
    }));
    sessionStorage.setItem('portfolio-demo', JSON.stringify(saved));
  });
  await page.reload();
  await openAssetFilters(page);
  const type = page.getByRole('combobox', { name: 'Asset class', exact: true });
  await type.click();
  await page.getByRole('option', { name: 'Stocks', exact: true }).click();
  await type.press('Escape');
  await expect(page.locator('.asset-name-button:visible strong, .mobile-asset:visible .mobile-asset-name strong')).toHaveText(['Company stock', 'Index ETF']);
  await openAssetFilters(page);
  await page.getByRole('combobox', { name: 'Group by', exact: true }).fill('Asset class');
  await page.getByRole('option', { name: 'Asset class', exact: true }).click();
  const headings = page.locator('.asset-group:visible, .mobile-asset-group:visible');
  await expect(headings).toHaveCount(1);
  await expect(headings).toContainText('Stocks');
  await expect(headings).toContainText('$200');
  await page.goto('/');
  const allocation = allocationPanel(page, 'Asset allocation');
  await expect(allocation.locator('.allocation-row')).toHaveCount(2);
  await expect(allocation.getByRole('button', { name: /Stocks/ })).toContainText('$200.00');
  await page.getByRole('combobox', { name: 'Chart scope', exact: true }).click();
  await page.getByRole('option', { name: 'Stocks', exact: true }).click();
  await expect(page.locator('.chart-value')).toHaveText('$200');
  await expect(page.locator('.chart-change strong')).toContainText('+$20');
  await expect(page.locator('.change-percent')).toHaveText('+10.00%');
  expect(await page.evaluate(() => JSON.parse(sessionStorage.getItem('portfolio-demo')!).state.snapshots[0].summaries.categories.map((group: { key: string }) => group.key))).toEqual(['equity', 'fund', 'cash']);
});

test('combines network choices in a dropdown with icons and resets them', async ({ page }, testInfo) => {
  await openAssetFilters(page);
  const networks = page.getByRole('combobox', { name: 'Networks', exact: true });
  await networks.click();
  await expect(page.getByRole('option')).toHaveCount(3);
  await page.getByRole('option', { name: 'Ethereum', exact: true }).click();
  await page.getByRole('option', { name: 'Base', exact: true }).click();
  const names = page.locator('.asset-name-button:visible strong, .mobile-asset:visible .mobile-asset-name strong');
  await expect(names).toHaveText(['Zeta largest', 'Beta one dollar', 'Alpha dust', 'Debt', 'Unknown value']);
  await expect(page.getByRole('option', { name: 'Ethereum', exact: true })).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByRole('option', { name: 'Base', exact: true }).locator('img')).toBeVisible();
  await networks.press('Escape');
  await expect(networks).toHaveValue('Base, Ethereum');
  await page.getByRole('button', { name: 'Reset networks', exact: true }).click();
  await expect(names).toHaveCount(6);
  await expect(networks).toHaveValue('');
  await expect(page.locator('.entity-icon img:visible').first()).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({ path: testInfo.outputPath('asset-list.png'), fullPage: true });
});

test('searchable choices are alphabetical, keyboard accessible and restore the selected value on escape', async ({ page }) => {
  await openAssetFilters(page);
  const type = page.getByRole('combobox', { name: 'Asset class', exact: true });
  await type.click();
  const labels = await page.getByRole('option').allTextContents();
  expect(labels.map(label => label.replace('✓', '').trim())).toEqual(['Cash & equivalents', 'Crypto', 'Other', 'Private investments', 'Stocks']);
  await type.fill('stock');
  await type.press('ArrowDown');
  await type.press('Enter');
  await type.press('Escape');
  await expect(type).toHaveValue('Stocks');
  await type.fill('no matches');
  await expect(page.getByText('No matching options')).toBeVisible();
  await type.press('Escape');
  await expect(type).toHaveValue('Stocks');
  await page.goto('/settings');
  const timezone = page.getByRole('combobox', { name: 'Timezone', exact: true });
  await timezone.fill('Cairo');
  await page.getByRole('option', { name: /^Africa\/Cairo \(UTC/ }).click();
  await expect(timezone).toHaveValue(/^Africa\/Cairo \(UTC/);
  await expect.poll(() => storedSettings(page)).toMatchObject({ timezone: 'Africa/Cairo' });
  await page.reload();
  await expect(timezone).toHaveValue(/^Africa\/Cairo \(UTC/);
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
  await openAssetFilters(page);
  await page.getByRole('combobox', { name: 'Group by', exact: true }).fill('instrument');
  await page.getByRole('option', { name: 'Instrument', exact: true }).click();
  await expect(page.locator('.asset-group:visible, .mobile-asset-group:visible')).toHaveCount(2);
  const names = await page.locator('.asset-name-button:visible strong, .mobile-asset:visible .mobile-asset-name strong').allTextContents();
  expect(names.indexOf('Alpha dust')).toBe(names.indexOf('Beta one dollar') + 1);
});

test('orders groups by visible net value and recomputes totals after filtering', async ({ page }) => {
  await page.evaluate(() => {
    const saved = JSON.parse(sessionStorage.getItem('portfolio-demo')!);
    const second = { ...saved.state.accounts[0], id: '00000000-0000-4000-8000-000000000099', name: 'A small wallet', address: `0x${'2'.repeat(40)}` };
    saved.state.accounts.push(second);
    saved.state.positions[0].accountId = second.id;
    sessionStorage.setItem('portfolio-demo', JSON.stringify(saved));
  });
  await page.reload();
  await openAssetFilters(page);
  await page.getByRole('combobox', { name: 'Group by', exact: true }).fill('account');
  await page.getByRole('option', { name: 'Account', exact: true }).click();
  const groups = page.locator('.asset-group:visible, .mobile-asset-group:visible');
  await expect(groups.nth(0)).toContainText('Wallet');
  await expect(groups.nth(0).locator('.number')).toHaveText('$119');
  await expect(groups.nth(0)).not.toContainText('unvalued');
  await expect(groups.nth(1).locator('.number')).toHaveText('$1');
  await sortAssets(page, 'Value (USD)');
  await expect(groups.nth(0)).toContainText('A small wallet');
  await openAssetFilters(page);
  await page.getByLabel('Hide values below $1', { exact: true }).check();
  await expect(groups).toHaveCount(1);
  await expect(groups.locator('.number')).toHaveText('$119');
});

test('shows token amount, separate protocol/network icons and the full ERC-20 contract', async ({ page }) => {
  const contract = `0x${'3'.repeat(40)}`;
  await page.evaluate((contract) => {
    const saved = JSON.parse(sessionStorage.getItem('portfolio-demo')!);
    saved.state.positions = [{ ...saved.state.positions[1], name: 'WBTC', quantity: '1.2345', chainId: '1', iconUrl: 'https://static.debank.com/token.png', protocolIconUrl: 'https://static.debank.com/protocol.png',
      privateInstrument: { id: 'token', assetType: 'crypto', name: 'WBTC', symbol: 'WBTC', currency: 'USD', quoteUnitFactor: '1', provider: 'DeBank', providerId: 'token', exchange: null, isin: null, chainId: '1', contractAddress: contract, native: false, iconUrl: 'https://static.debank.com/token.png' } }];
    sessionStorage.setItem('portfolio-demo', JSON.stringify(saved));
  }, contract);
  await page.reload();
  await expect(page.locator('.asset-icon img:visible')).toHaveAttribute('src', 'https://static.debank.com/token.png');
  await expect(page.locator('.asset-locations:visible')).toContainText('Ethereum');
  await expect(page.locator('.asset-locations:visible img[src="https://static.debank.com/protocol.png"]')).toBeVisible();
  await expect(page.getByText('1.2345', { exact: true }).filter({ visible: true })).toBeVisible();
  await page.evaluate(() => Object.defineProperty(navigator.clipboard, 'writeText', { configurable: true, value: async (value: string) => sessionStorage.setItem('copied-address', value) }));
  await expect(page.locator('.contract-address:visible')).toHaveCount(0);
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await page.locator('.asset-name-button:visible, .mobile-asset-title:visible').click();
  await expect(page.getByRole('dialog').getByText(contract, { exact: true })).toBeVisible();
  await expect(page.getByRole('dialog').getByRole('link', { name: contract })).toHaveAttribute('href', `https://etherscan.io/token/${contract}`);
  await page.getByRole('dialog').getByRole('button', { name: 'Copy contract address', exact: true }).click();
  expect(await page.evaluate(() => sessionStorage.getItem('copied-address'))).toBe(contract);
});

test('defaults to hiding dust and remembers both checkbox values across reloads and pages', async ({ page }) => {
  await page.evaluate(() => localStorage.clear());
  await page.reload();
  await openAssetFilters(page);
  const hide = page.getByLabel('Hide values below $1', { exact: true });
  const names = page.locator('.asset-name-button:visible strong, .mobile-asset:visible .mobile-asset-name strong');
  await expect(hide).toBeChecked();
  await expect(names).not.toContainText(['Alpha dust']);
  await hide.uncheck();
  await page.reload();
  await expect(hide).not.toBeChecked();
  await expect(names).toContainText(['Alpha dust']);
  await openAssetFilters(page);
  await hide.check();
  await page.goto('/');
  await page.getByRole('link', { name: 'View all assets' }).click();
  await openAssetFilters(page);
  await expect(hide).toBeChecked();
  await expect(names).not.toContainText(['Alpha dust']);
});

test('sorts amount and USD unit price numerically with unavailable values last', async ({ page, isMobile }) => {
  await page.evaluate(() => {
    const saved = JSON.parse(sessionStorage.getItem('portfolio-demo')!);
    const fixtures = [
      { name: 'FX deposit', kind: 'bank_deposit', quantity: '100', valuationMode: 'fx', currency: 'EUR' },
      { name: 'Quoted equity', quantity: '2', valuationMode: 'market', currency: 'GBP', instrumentId: 'equity' },
      { name: 'Imported token', quantity: '10', valuationMode: 'manual_total', currency: 'USD', manualTotalValue: '35' },
      { name: 'Tiny price', quantity: '0', valuationMode: 'manual_price', currency: 'USD', manualUnitPrice: '0.00000012' },
      { name: 'Unknown value', quantity: null, valuationMode: 'manual_total', currency: 'JPY', manualTotalValue: '1' }
    ];
    saved.state.positions = fixtures.map((values, i) => ({ ...saved.state.positions[i], ...values, direction: 'asset', source: 'manual', observedAt: `2026-10-0${i + 1}T10:00:00Z` }));
    saved.state.instruments = [{ id: 'equity', assetType: 'equity', name: 'Quoted equity', symbol: 'TEST', currency: 'GBP', quoteUnitFactor: '0.01', provider: null, providerId: null, exchange: 'LSE', isin: null, chainId: null, contractAddress: null, native: false, iconUrl: null }];
    saved.state.quotes = [
      { id: 'eur', instrumentId: null, currency: 'EUR', price: '1.1', kind: 'fx' },
      { id: 'gbp', instrumentId: null, currency: 'GBP', price: '1.25', kind: 'fx' },
      { id: 'equity-price', instrumentId: 'equity', currency: 'GBP', price: '200', kind: 'close' }
    ].map(quote => ({ ...quote, observedAt: new Date().toISOString(), fetchedAt: new Date().toISOString(), source: 'manual', dataDate: null, stale: false }));
    sessionStorage.setItem('portfolio-demo', JSON.stringify(saved));
  });
  await page.reload();
  const names = page.locator('.asset-name-button:visible strong, .mobile-asset:visible .mobile-asset-name strong');
  const sort = (name: string) => sortAssets(page, name);
  await sort('Amount');
  await expect(names).toHaveText(['FX deposit', 'Imported token', 'Quoted equity', 'Tiny price', 'Unknown value']);
  await sort('Amount');
  await expect(names).toHaveText(['Tiny price', 'Quoted equity', 'Imported token', 'FX deposit', 'Unknown value']);
  await sort('Price (USD)');
  await expect(names).toHaveText(['Imported token', 'Quoted equity', 'FX deposit', 'Tiny price', 'Unknown value']);
  const prices = page.locator('.asset-price:visible');
  // Phone cards show "amount × price" only for positions with an amount; the table keeps a dash.
  await expect(prices).toHaveText(['$3.50', '$2.50', '$1.10', '$0.00000012', ...(isMobile ? [] : ['—'])]);
  await sort('Price (USD)');
  await expect(names).toHaveText(['Tiny price', 'FX deposit', 'Quoted equity', 'Imported token', 'Unknown value']);
});

test('combines multiple types, accounts and statuses and expands or collapses groups', async ({ page }) => {
  await page.evaluate(() => {
    const saved = JSON.parse(sessionStorage.getItem('portfolio-demo')!);
    saved.state.accounts.push({ ...saved.state.accounts[0], id: 'second', name: 'Second wallet' });
    saved.state.positions[1].accountId = 'second';
    saved.state.positions[1].assetType = 'cash';
    saved.state.positions[1].source = 'manual';
    saved.state.positions[1].stale = true;
    saved.state.positions[3].assetType = 'equity';
    sessionStorage.setItem('portfolio-demo', JSON.stringify(saved));
  });
  await page.reload();
  await openAssetFilters(page);
  for (const [label, options] of [['Asset class', ['Cash & equivalents', 'Crypto']], ['Account', ['Second wallet', 'Wallet']], ['Valuation quality', ['Stale', 'Unvalued']]] as const) {
    const select = page.getByRole('combobox', { name: label, exact: true });
    await select.click();
    for (const name of options) await page.getByRole('option', { name, exact: true }).click();
    await select.press('Escape');
  }
  const names = page.locator('.asset-name-button:visible strong, .mobile-asset:visible .mobile-asset-name strong');
  await expect(names).toHaveText(['Zeta largest', 'Unknown value']);
  const group = page.getByRole('combobox', { name: 'Group by', exact: true });
  await group.fill('account');
  await page.getByRole('option', { name: 'Account', exact: true }).click();
  const toggle = page.getByRole('button', { name: 'Second wallet', exact: true }).filter({ visible: true });
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await expect(names).toHaveText(['Unknown value']);
  await expect(page.locator('.asset-group:visible, .mobile-asset-group:visible').first()).toContainText('$100');
  await toggle.press('Enter');
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  await expect(names).toHaveText(['Zeta largest', 'Unknown value']);
  await page.getByRole('button', { name: 'Reset valuation quality', exact: true }).click();
  await expect(names).toHaveCount(5);
  await page.getByRole('button', { name: 'Reset asset class', exact: true }).click();
  await expect(names).toHaveCount(6);
});

test('tiny allocation slices retain their actual area and have interactive legend tooltips', async ({ page }) => {
  await page.evaluate(() => {
    const saved = JSON.parse(sessionStorage.getItem('portfolio-demo')!);
    saved.state.accounts[0].valuationMode = 'detailed';
    saved.state.positions = saved.state.positions.slice(0, 4).map((p: Position, i: number) => ({ ...p, source: 'manual', currency: 'USD', assetType: ['crypto', 'cash', 'other', 'private'][i], kind: 'standard', manualTotalValue: ['150787', '10960.93', '4', '0.01'][i] }));
    sessionStorage.setItem('portfolio-demo', JSON.stringify(saved));
  });
  await page.goto('/');
  const panel = allocationPanel(page, 'Asset allocation');
  const purplePixels = await panel.locator('svg').evaluate(async svg => {
    const img = new Image();
    img.src = `data:image/svg+xml;base64,${btoa(new XMLSerializer().serializeToString(svg))}`;
    await img.decode();
    const canvas = document.createElement('canvas'); canvas.width = canvas.height = 320;
    const ctx = canvas.getContext('2d')!; ctx.drawImage(img, 0, 0, 320, 320);
    const pixels = ctx.getImageData(0, 0, 320, 320).data;
    let count = 0;
    for (let i = 0; i < pixels.length; i += 4) if (pixels[i] === 125 && pixels[i + 1] === 114 && pixels[i + 2] === 163 && pixels[i + 3] > 128) count++;
    return count;
  });
  expect(purplePixels).toBeLessThan(3);
  // A page scroll closes the tooltip, so history finishes loading and the row is in view before the keyboard steps.
  await expect(page.locator('.chart-wrap')).toHaveAttribute('aria-busy', 'false');
  const privateRow = panel.getByRole('button', { name: /Private investments/ });
  await privateRow.evaluate(row => row.scrollIntoView({ block: 'center', behavior: 'instant' }));
  await privateRow.focus();
  await page.keyboard.press('Shift+Tab');
  await page.keyboard.press('Tab');
  await expect(page.getByRole('tooltip')).toContainText('Private investments');
  await expect(page.getByRole('tooltip')).toContainText('$0.01');
  await page.keyboard.press('Escape');
  await expect(page.getByRole('tooltip')).toHaveCount(0);
  const svg = panel.locator('svg');
  const box = (await svg.boundingBox())!;
  await page.mouse.move(box.x + box.width * 0.86, box.y + box.height * 0.5);
  await expect(page.getByRole('tooltip')).toContainText('Crypto');
  await expect(page.getByRole('tooltip')).toContainText('93.2%');
});

test('counts wallet stablecoins as cash in the allocation, asset subtitles and the class filter', async ({ page }) => {
  await page.evaluate(() => {
    const saved = JSON.parse(sessionStorage.getItem('portfolio-demo')!);
    // The listed tokens explain DeBank's whole total, so the wallet has no remainder.
    Object.assign(saved.state.accounts[0], { valuationMode: 'detailed', totalValueUsd: '2100.05' });
    const tokens = [['USD Coin', 'USDC', '100', '100.05', '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48'], ['Ether', 'ETH', '1', '2000', null]];
    saved.state.positions = tokens.map(([name, symbol, quantity, value, contractAddress], i) => ({ ...saved.state.positions[i], name, kind: 'standard', protocol: null, chainId: '1', quantity, manualTotalValue: value,
      privateInstrument: { id: `token-${i}`, assetType: 'crypto', name, symbol, currency: 'USD', quoteUnitFactor: '1', provider: 'DeBank', providerId: `token-${i}`, exchange: null, isin: null, chainId: '1', contractAddress, native: !contractAddress, iconUrl: null } }));
    sessionStorage.setItem('portfolio-demo', JSON.stringify(saved));
  });
  await page.goto('/');
  const allocation = allocationPanel(page, 'Asset allocation');
  await expect(allocation.locator('.allocation-row')).toHaveCount(2);
  await expect(allocation.getByRole('button', { name: /Cash & equivalents/ })).toContainText('$100');
  await expect(allocation.getByRole('button', { name: /Crypto/ })).toContainText('$2,000');
  await page.goto('/assets');
  await openAssetFilters(page);
  const classes = page.getByRole('combobox', { name: 'Asset class', exact: true });
  await classes.fill('Cash');
  await page.getByRole('option', { name: 'Cash & equivalents', exact: true }).click();
  await classes.press('Escape');
  await expect(page.locator('.asset-name-button:visible strong, .mobile-asset:visible .mobile-asset-name strong')).toHaveText(['USD Coin']);
  await expect(page.locator('.asset-name-button:visible small, .mobile-asset:visible .mobile-asset-name > small:first-of-type')).toHaveText(['USDC · Cash & equivalents']);
});

test('combines protocol and network multiselects and groups by protocol with reset controls', async ({ page }, testInfo) => {
  await page.evaluate(() => {
    const saved = JSON.parse(sessionStorage.getItem('portfolio-demo')!);
    saved.state.positions[1].protocol = 'Compound';
    saved.state.positions[2].protocol = null;
    sessionStorage.setItem('portfolio-demo', JSON.stringify(saved));
  });
  await page.reload();
  await openAssetFilters(page);
  const protocols = page.getByRole('combobox', { name: 'DeFi protocols', exact: true });
  await protocols.fill('comp');
  await expect(page.getByRole('option', { name: 'Compound' }).locator('img')).toBeVisible();
  await page.getByRole('option', { name: 'Compound' }).click();
  await protocols.fill('aave');
  await protocols.press('ArrowDown');
  await protocols.press('Enter');
  await protocols.press('Escape');
  await expect(protocols).toHaveValue('Aave, Compound');
  await openAssetFilters(page);
  const networks = page.getByRole('combobox', { name: 'Networks', exact: true });
  await networks.fill('Base');
  await page.getByRole('option', { name: 'Base', exact: true }).click();
  await networks.press('Escape');
  const names = page.locator('.asset-name-button:visible strong, .mobile-asset:visible .mobile-asset-name strong');
  await expect(names).toHaveText(['Zeta largest', 'Unknown value']);
  await page.getByRole('button', { name: 'Reset networks', exact: true }).click();
  await page.getByRole('button', { name: 'Reset defi protocols', exact: true }).click();
  const group = page.getByRole('combobox', { name: 'Group by', exact: true });
  await group.fill('Protocol');
  await page.getByRole('option', { name: 'DeFi protocol', exact: true }).click();
  const headings = page.locator('.asset-group:visible, .mobile-asset-group:visible');
  await expect(headings).toHaveCount(3);
  await expect(headings.nth(0)).toContainText('Compound');
  await expect(headings.nth(0).locator('.number')).toHaveText('$100');
  await expect(headings.nth(1)).toContainText('Aave');
  await expect(headings.nth(2)).toContainText('Not in DeFi');
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({ path: testInfo.outputPath('protocol-groups.png'), fullPage: true });
  await page.getByRole('button', { name: 'Reset group by', exact: true }).click();
  await expect(headings).toHaveCount(0);
});

test('saves browser timezone and clock format for balance confirmation details', async ({ page }, testInfo) => {
  await page.evaluate(() => {
    const saved = JSON.parse(sessionStorage.getItem('portfolio-demo')!);
    saved.state.positions.forEach((position: Position) => position.observedAt = new Date(Date.now() - 3 * 3600000).toISOString());
    sessionStorage.setItem('portfolio-demo', JSON.stringify(saved));
  });
  await page.reload();
  await expect(page.locator('.asset-table time, .mobile-assets time')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Updated', exact: true })).toHaveCount(0);
  await page.locator('.asset-name-button:visible, .mobile-asset-title:visible').first().click();
  const confirmed = page.getByRole('dialog').locator('dl > div').filter({ has: page.getByText('Balance confirmed', { exact: true }) }).locator('dd');
  await expect(confirmed).toHaveText(/\d{2}:\d{2}$/);
  await page.goto('/settings');
  const timezone = page.getByRole('combobox', { name: 'Timezone', exact: true });
  await timezone.fill('Kolkata');
  if (!await page.getByRole('option', { name: /Kolkata/ }).count()) await timezone.fill('Calcutta');
  await page.getByRole('option', { name: /UTC\+05:30/ }).click();
  const twelveHour = page.getByRole('radio', { name: '12-hour · 11:59 PM', exact: true });
  const twentyFourHour = page.getByRole('radio', { name: '24-hour · 23:59', exact: true });
  await twelveHour.check();
  await expect.poll(() => storedSettings(page)).toMatchObject({ timezone: expect.stringMatching(/Kolkata|Calcutta/), timeFormat: '12h' });
  await page.reload();
  await expect(timezone).toHaveValue(/UTC\+05:30/);
  await expect(twelveHour).toBeChecked();
  await page.goto('/assets');
  await page.locator('.asset-name-button:visible, .mobile-asset-title:visible').first().click();
  await expect(confirmed).toHaveText(/[AP]M$/);
  await page.goto('/settings');
  await page.getByRole('button', { name: 'Use browser timezone', exact: true }).click();
  const system = await page.evaluate(() => Intl.DateTimeFormat().resolvedOptions().timeZone.replaceAll('_', ' '));
  await expect(timezone).toHaveValue(new RegExp(system.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  await twentyFourHour.check();
  await expect(twentyFourHour).toBeChecked();
  await expect.poll(() => storedSettings(page)).toMatchObject({ timezone: system.replaceAll(' ', '_'), timeFormat: '24h' });
  await page.screenshot({ path: testInfo.outputPath('time-preferences.png'), fullPage: true });
});

test('saves preferences as soon as one is chosen, with no save button', async ({ page, context }) => {
  await page.goto('/settings');
  const preferences = page.locator('.settings-panel').filter({ has: page.getByRole('heading', { name: 'Preferences', exact: true }) });
  await expect(preferences.getByRole('button', { name: /save/i })).toHaveCount(0);
  await expect(preferences.getByRole('button', { name: 'Reset timezone', exact: true }), 'the timezone is required, so it has no clear button').toHaveCount(0);
  const timezone = preferences.getByRole('combobox', { name: 'Timezone', exact: true });
  await timezone.fill('Tokyo');
  await expect(page.getByRole('option', { name: /^Asia\/Tokyo/ })).toBeVisible();
  expect((await storedSettings(page)).timezone, 'typing a search saves nothing').toBe('UTC');
  await page.getByRole('option', { name: /^Asia\/Tokyo/ }).click();
  await expect.poll(() => storedSettings(page)).toMatchObject({ timezone: 'Asia/Tokyo' });
  const twelveHour = preferences.getByRole('radio', { name: '12-hour · 11:59 PM', exact: true });
  await twelveHour.check();
  await expect.poll(() => storedSettings(page)).toMatchObject({ timezone: 'Asia/Tokyo', timeFormat: '12h' });
  await context.setOffline(true);
  await expect(timezone).toBeDisabled();
  await expect(preferences.getByRole('button', { name: 'Use browser timezone', exact: true })).toBeDisabled();
  await expect(twelveHour).toBeDisabled();
  await expect(preferences.getByRole('radio', { name: 'Dark', exact: true }), 'the theme is kept on this device').toBeEnabled();
  await context.setOffline(false);
  await expect(twelveHour).toBeEnabled();
  await page.reload();
  await expect(timezone).toHaveValue(/^Asia\/Tokyo/);
  await expect(twelveHour).toBeChecked();
});

test('shows numbers and money in the chosen format everywhere', async ({ page }, testInfo) => {
  await page.goto('/settings');
  const preferences = page.locator('.settings-panel').filter({ has: page.getByRole('heading', { name: 'Preferences', exact: true }) });
  await expect(preferences.getByRole('radio', { name: '1,234.56', exact: true })).toBeChecked();
  await expect(preferences.getByRole('radio', { name: '$1,234', exact: true })).toBeChecked();
  await preferences.getByRole('radio', { name: /^1\s234,56$/ }).check();
  // The currency samples follow the number format just chosen.
  await preferences.getByRole('radio', { name: /^1\s234\sUSD$/ }).check();
  await expect.poll(() => storedSettings(page)).toMatchObject({ numberFormat: 'space_comma', currencyFormat: 'code_after' });
  await page.screenshot({ path: testInfo.outputPath('number-preferences.png'), fullPage: true });
  await page.reload();
  await expect(preferences.getByRole('radio', { name: /^1\s234\sUSD$/ })).toBeChecked();
  await page.goto('/assets');
  await expect(page.getByText(/^100\sUSD$/).filter({ visible: true }).first()).toBeVisible();
  await expect(page.getByText(/^66,7%$/).filter({ visible: true }).first()).toBeVisible();
  await openAssetFilters(page);
  await expect(page.getByLabel(/^Hide values below 1\sUSD$/)).toBeVisible();
  await expect(page.getByText('$', { exact: false })).toHaveCount(0);
  await page.screenshot({ path: testInfo.outputPath('number-format-assets.png'), fullPage: true });
});

test('allocation charts retain debts and missing values without drawing negative slices', async ({ page }, testInfo) => {
  await page.evaluate(() => {
    const saved = JSON.parse(sessionStorage.getItem('portfolio-demo')!);
    // A manually tracked wallet valued by its positions, without a DeBank total to reconcile.
    Object.assign(saved.state.accounts[0], { valuationMode: 'detailed', source: 'manual' });
    saved.state.positions[4].assetType = 'other';
    sessionStorage.setItem('portfolio-demo', JSON.stringify(saved));
  });
  await page.goto('/');
  await expect(page.getByRole('img', { name: 'Asset allocation: share of positive balances', exact: true })).toBeVisible();
  await expect(page.getByRole('img', { name: 'By account: share of positive balances', exact: true })).toBeVisible();
  const allocation = allocationPanel(page, 'Asset allocation');
  await expect(allocation.locator('.allocation-segment')).toHaveCount(1);
  await expect(allocation).toContainText('-$2');
  await expect(allocation).toContainText('1 unvalued');
  await page.screenshot({ path: testInfo.outputPath('allocation-charts.png'), fullPage: true });
  await page.evaluate(() => {
    const saved = JSON.parse(sessionStorage.getItem('portfolio-demo')!);
    saved.state.positions = [saved.state.positions[4]];
    sessionStorage.setItem('portfolio-demo', JSON.stringify(saved));
  });
  await page.reload();
  await expect(page.getByRole('img', { name: 'Asset allocation: no positive balances', exact: true })).toBeVisible();
  await expect(page.locator('.allocation-segment')).toHaveCount(0);
  await expect(allocation).toContainText('-$2');
});

test('persists an account website and displays its favicon using only the hostname', async ({ page }) => {
  await page.evaluate(() => {
    const saved = JSON.parse(sessionStorage.getItem('portfolio-demo')!);
    saved.state.accounts[0].source = 'manual';
    sessionStorage.setItem('portfolio-demo', JSON.stringify(saved));
  });
  const requests: string[] = [];
  await page.route('https://icons.duckduckgo.com/**', route => { requests.push(route.request().url()); return route.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24"><rect width="24" height="24" fill="teal"/></svg>' }); });
  await page.goto('/accounts');
  await page.getByRole('button', { name: 'Actions for Wallet', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Edit', exact: true }).click();
  await page.getByLabel('Website for icon', { exact: true }).fill('https://wio.io/private/path?secret=123');
  await page.getByRole('button', { name: 'Save account', exact: true }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await page.reload();
  await expect(page.locator('.account-name-button img')).toHaveAttribute('src', 'https://icons.duckduckgo.com/ip3/wio.io.ico');
  await page.goto('/assets');
  await expect(page.locator('.account-name img:visible').first()).toBeVisible();
  expect(requests.length).toBeGreaterThan(0);
  expect(requests.every(url => url === 'https://icons.duckduckgo.com/ip3/wio.io.ico')).toBe(true);
  await page.goto('/');
  const accountAllocation = allocationPanel(page, 'By account');
  await accountAllocation.getByRole('button', { name: /Wallet/ }).focus();
  await page.keyboard.press('Shift+Tab');
  await page.keyboard.press('Tab');
  await expect(page.getByRole('tooltip').locator('.account-name img')).toHaveAttribute('src', 'https://icons.duckduckgo.com/ip3/wio.io.ico');
  await page.goto('/accounts');
  await page.getByRole('button', { name: 'Actions for Wallet', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Edit', exact: true }).click();
  await expect(page.getByLabel('Website for icon', { exact: true })).toHaveValue('https://wio.io/private/path?secret=123');
  await page.getByLabel('Website for icon', { exact: true }).fill('');
  await page.getByRole('button', { name: 'Save account', exact: true }).click();
  await expect(page.locator('.account-name-button img')).toHaveCount(0);
});

test('overview charts open the filtered asset list or the account, and the list keeps its filters in the address', async ({ page }) => {
  const names = page.locator('.asset-name-button:visible strong, .mobile-asset:visible .mobile-asset-name strong');
  await page.goto('/');
  // The overview shows the same table as the Assets page, limited to the largest holdings.
  const top = page.locator('section.asset-section.compact');
  await expect(top.locator('.asset-table th').filter({ hasText: /^(Amount|Price \(USD\)|Value \(USD\)|Share)$/ })).toHaveCount(4);
  await allocationPanel(page, 'Asset allocation').locator('.allocation-row').filter({ hasText: 'Crypto' }).click();
  await expect(page).toHaveURL(/\/assets\?class=crypto$/);
  await openAssetFilters(page);
  await expect(page.getByRole('combobox', { name: 'Asset class', exact: true })).toHaveValue('Crypto');
  await page.getByRole('searchbox', { name: 'Search assets' }).fill('zeta');
  await expect(page).toHaveURL(/\/assets\?q=zeta&class=crypto$/);
  await expect(names).toHaveText(['Zeta largest']);
  // A copied address opens the same view, even after the filters were cleared in this session.
  const address = page.url();
  await page.getByRole('searchbox', { name: 'Search assets' }).fill('');
  await expect(page).toHaveURL(/\/assets\?class=crypto$/);
  await page.goto(address);
  await expect(names).toHaveText(['Zeta largest']);
  await page.goto('/');
  await allocationPanel(page, 'By account').locator('.allocation-row').filter({ hasText: 'Wallet' }).click();
  await expect(page.getByRole('dialog')).toContainText('Account positions');
});

test('sorts by asset name, account and share as well as by figures', async ({ page }) => {
  await page.evaluate(() => {
    const saved = JSON.parse(sessionStorage.getItem('portfolio-demo')!);
    saved.state.accounts.push({ ...saved.state.accounts[0], id: 'another', name: 'Another wallet' });
    saved.state.positions.find((position: Position) => position.name === 'Gamma medium').accountId = 'another';
    sessionStorage.setItem('portfolio-demo', JSON.stringify(saved));
  });
  await page.reload();
  const names = page.locator('.asset-name-button:visible strong, .mobile-asset:visible .mobile-asset-name strong');
  const sort = (name: string) => sortAssets(page, name);
  // Names sort A to Z first, then reverse.
  await sort('Asset');
  await expect(names).toHaveText(['Alpha dust', 'Beta one dollar', 'Debt', 'Gamma medium', 'Unknown value', 'Zeta largest']);
  await expect(page).toHaveURL(/sort=name/);
  await sort('Asset');
  await expect(names).toHaveText(['Zeta largest', 'Unknown value', 'Gamma medium', 'Debt', 'Beta one dollar', 'Alpha dust']);
  // Accounts sort by name, with the largest holding first inside each.
  await sort('Account');
  await expect(names.nth(0)).toHaveText('Gamma medium');
  await expect(names.nth(1)).toHaveText('Zeta largest');
  // Share sorts largest first; a debt and an unvalued holding have no share and come last.
  await sort('Share');
  await expect(names).toHaveText(['Zeta largest', 'Gamma medium', 'Beta one dollar', 'Alpha dust', 'Debt', 'Unknown value']);
});

test('hides columns from the table settings, keeps the choice and marks an outdated price beside it', async ({ page, isMobile }) => {
  await page.evaluate(() => {
    const saved = JSON.parse(sessionStorage.getItem('portfolio-demo')!);
    const old = new Date(Date.now() - 3 * 86_400_000).toISOString();
    const zeta = saved.state.positions.find((position: Position) => position.name === 'Zeta largest');
    Object.assign(zeta, { kind: 'standard', protocol: null, assetType: 'equity', quantity: '2', valuationMode: 'market', currency: 'USD', instrumentId: 'equity', source: 'manual', manualTotalValue: null });
    saved.state.instruments = [{ id: 'equity', assetType: 'equity', name: 'Zeta largest', symbol: 'ZETA', currency: 'USD', quoteUnitFactor: '1', provider: 'yahoo', providerId: 'ZETA', exchange: 'NMS', isin: null, chainId: null, contractAddress: null, native: false, iconUrl: null }];
    saved.state.quotes = [{ id: 'zeta-price', instrumentId: 'equity', currency: 'USD', price: '50', kind: 'close', observedAt: old, fetchedAt: old, source: 'manual', dataDate: null, stale: true }];
    sessionStorage.setItem('portfolio-demo', JSON.stringify(saved));
  });
  await page.reload();
  const columnSorts = (name: string, count: number) => checkAssetSort(page, name, sort => expect(sort).toHaveCount(count));
  // An outdated price shows as a clock beside the price, not as text under the value.
  const marker = page.getByRole('button', { name: /^Price outdated\. Last price/ }).filter({ visible: true });
  await expect(marker).toHaveCount(1);
  await expect(marker.locator('..')).toContainText('$50.00');
  await expect(page.getByText('Price outdated', { exact: true }).filter({ visible: true })).toHaveCount(0);
  if (!isMobile) {
    await marker.hover();
    await expect(page.locator('.stale-tooltip')).toContainText('Last price 3 days ago');
  }

  await openAssetFilters(page);
  await page.getByRole('button', { name: 'Table settings' }).filter({ visible: true }).click();
  await expect(page.getByLabel('Value', { exact: true })).toBeDisabled();
  await page.getByLabel('Price', { exact: true }).uncheck();
  await page.getByLabel('Share', { exact: true }).uncheck();
  await page.keyboard.press('Escape');
  await columnSorts('Price (USD)', 0);
  await columnSorts('Share', 0);
  // With the price hidden, the marker moves beside the value.
  await expect(marker.locator('..')).toContainText('$100');

  // The choice stays after a reload, and one action shows every column again.
  await page.reload();
  await columnSorts('Price (USD)', 0);
  await columnSorts('Amount', 1);
  await openAssetFilters(page);
  await page.getByRole('button', { name: 'Table settings' }).filter({ visible: true }).click();
  await page.getByRole('button', { name: 'Show all columns' }).click();
  await columnSorts('Price (USD)', 1);
  await columnSorts('Share', 1);
  expect(await page.evaluate(() => localStorage.getItem('portfolio-asset-hidden-columns'))).toBeNull();
});
