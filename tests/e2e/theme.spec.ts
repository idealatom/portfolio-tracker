import { expect, test, type Page } from '@playwright/test';
import type { Account, PortfolioData, Position } from '../../src/lib/domain/types.ts';

const now = '2026-10-27T12:00:00.000Z';
const ownerId = '00000000-0000-4000-8000-000000000001';

test.beforeEach(async ({ page }) => {
  await page.clock.install({ time: new Date(now) });
  const broker: Account = { id: '00000000-0000-4000-8000-000000000002', ownerId, name: 'Broker', kind: 'broker', address: null, valuationMode: 'detailed', source: 'manual', totalValueUsd: null, totalObservedAt: null, observationId: null, detailComplete: false, stale: false, archived: false, version: 1 };
  const base: Position = { id: '', ownerId, accountId: broker.id, instrumentId: null, name: '', assetType: 'other', kind: 'standard', direction: 'asset', quantity: null, valuationMode: 'manual_total', currency: 'USD', manualUnitPrice: null, manualTotalValue: '100', chainId: null, protocol: null, pool: null, observedAt: now, priceObservedAt: now, observationId: null, source: 'manual', stale: false, note: '', unlockAt: null, withdrawalRestriction: '', closed: false, version: 1 };
  const data: PortfolioData = {
    accounts: [broker],
    positions: [
      { ...base, id: '00000000-0000-4000-8000-000000000010', name: 'Euro cash', assetType: 'cash', quantity: '500', valuationMode: 'fx', currency: 'EUR', manualTotalValue: null },
      { ...base, id: '00000000-0000-4000-8000-000000000011', name: 'Locked venture', assetType: 'private', manualTotalValue: '3500', locked: true, unlockAt: '2027-01-01T00:00:00.000Z' },
      { ...base, id: '00000000-0000-4000-8000-000000000012', name: 'Stale holding', assetType: 'crypto', manualTotalValue: '900', stale: true },
      { ...base, id: '00000000-0000-4000-8000-000000000013', name: 'Card debt', assetType: 'cash', direction: 'liability', quantity: '120', valuationMode: 'fx', manualTotalValue: null },
      { ...base, id: '00000000-0000-4000-8000-000000000014', name: 'Unpriced share', assetType: 'equity', quantity: '3', valuationMode: 'manual_price', manualTotalValue: null }
    ],
    instruments: [], observations: [], snapshots: [], settings: { timezone: 'UTC', observationStartedAt: now },
    quotes: [{ id: 'fx:EUR', instrumentId: null, price: '1.1', currency: 'EUR', kind: 'fx', source: 'Frankfurter', observedAt: now, fetchedAt: now, dataDate: now.slice(0, 10), stale: false }]
  };
  await page.goto('/');
  await page.evaluate(state => sessionStorage.setItem('portfolio-demo', JSON.stringify({ state, version: 1 })), data);
});

/** Visible text whose colour against its effective background is below WCAG AA (4.5:1, or 3:1 for large text). */
function lowContrastText(page: Page) {
  return page.evaluate(() => {
    const parse = (value: string) => { const parts = value.match(/rgba?\(([^)]+)\)/)?.[1].split(/[\s,/]+/).filter(Boolean).map(Number); return parts ? [parts[0], parts[1], parts[2], parts[3] ?? 1] : null; };
    const blend = (top: number[], bottom: number[]) => [0, 1, 2].map(i => top[i] * top[3] + bottom[i] * (1 - top[3])).concat(1);
    const luminance = (color: number[]) => color.slice(0, 3).map(c => c / 255).map(c => c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4).reduce((sum, c, i) => sum + c * [0.2126, 0.7152, 0.0722][i], 0);
    const failures: string[] = [];
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      const element = walker.currentNode.parentElement;
      const text = walker.currentNode.textContent?.trim();
      if (!element || !text || !element.checkVisibility({ opacityProperty: true, visibilityProperty: true })) continue;
      const rect = element.getBoundingClientRect();
      if (!rect.width || !rect.height || element.closest('.sr-only')) continue;
      let opacity = 1;
      for (let node: Element | null = element; node; node = node.parentElement) opacity *= Number(getComputedStyle(node).opacity);
      if (opacity < 0.7) continue; // disabled controls are deliberately faded
      const layers: number[][] = [];
      for (let node: Element | null = element; node; node = node.parentElement) {
        const color = parse(getComputedStyle(node).backgroundColor);
        if (color && color[3] > 0) { layers.unshift(color); if (color[3] >= 1) break; }
      }
      const background = layers.reduce((under, layer) => blend(layer, under), [255, 255, 255, 1]);
      const style = getComputedStyle(element);
      const [high, low] = [luminance(blend(parse(style.color)!, background)), luminance(background)].sort((a, b) => b - a);
      const ratio = (high + 0.05) / (low + 0.05);
      const large = parseFloat(style.fontSize) >= 24 || (parseFloat(style.fontSize) >= 18.66 && Number(style.fontWeight) >= 700);
      if (ratio < (large ? 3 : 4.5)) failures.push(`${ratio.toFixed(2)}: "${text.slice(0, 40)}" (${style.color} on rgb(${background.slice(0, 3).map(Math.round).join(', ')}))`);
    }
    return failures;
  });
}

const rootBackground = (page: Page) => page.evaluate(() => getComputedStyle(document.documentElement).backgroundColor);
const light = 'rgb(246, 248, 249)', dark = 'rgb(13, 22, 27)';

test('follows the system colour scheme under Auto and keeps every page readable in dark mode', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'light' });
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Overview', exact: true })).toBeVisible();
  expect(await rootBackground(page)).toBe(light);

  await page.emulateMedia({ colorScheme: 'dark' });
  await expect.poll(() => rootBackground(page)).toBe(dark);
  expect(await page.evaluate(() => getComputedStyle(document.documentElement).colorScheme)).toBe('dark');

  for (const path of ['/', '/assets', '/accounts', '/history', '/settings']) {
    await page.goto(path);
    await expect(page.locator('main h1')).toBeVisible();
    expect(await lowContrastText(page), path).toEqual([]);
  }

  await page.goto('/assets');
  await page.getByRole('button', { name: /Locked venture/ }).first().click();
  await expect(page.getByRole('dialog')).toBeVisible();
  expect(await lowContrastText(page), 'asset details').toEqual([]);
  await page.keyboard.press('Escape');

  await page.getByRole('button', { name: /add asset/i }).first().click();
  await page.getByRole('dialog').getByRole('combobox').first().click();
  await expect(page.getByRole('option').first()).toBeVisible();
  expect(await lowContrastText(page), 'asset form with an open menu').toEqual([]);
});

test('a Light or Dark choice overrides the system, survives a reload and Auto hands back to the system', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'light' });
  await page.goto('/settings');
  const settings = page.getByRole('main').getByRole('radiogroup', { name: 'Theme' });
  const sidebar = page.locator('.sidebar').getByRole('radiogroup', { name: 'Theme' });
  await expect(settings.getByRole('radio', { name: 'Auto' })).toBeChecked();

  await settings.getByRole('radio', { name: 'Dark' }).check();
  expect(await rootBackground(page)).toBe(dark);
  if (await sidebar.isVisible()) await expect(sidebar.getByRole('radio', { name: 'Dark' })).toBeChecked();
  await page.reload();
  expect(await page.evaluate(() => document.documentElement.dataset.theme), 'applied before the app starts').toBe('dark');
  await expect(settings.getByRole('radio', { name: 'Dark' })).toBeChecked();
  expect(await rootBackground(page)).toBe(dark);

  await page.emulateMedia({ colorScheme: 'dark' });
  // The sidebar control is hidden on narrow screens, where Settings is the only one.
  await (await sidebar.isVisible() ? sidebar : settings).getByRole('radio', { name: 'Light' }).check();
  expect(await rootBackground(page)).toBe(light);
  await expect(settings.getByRole('radio', { name: 'Light' })).toBeChecked();
  await page.reload();
  expect(await rootBackground(page)).toBe(light);

  await settings.getByRole('radio', { name: 'Auto' }).check();
  expect(await rootBackground(page)).toBe(dark);
  expect(await page.evaluate(() => localStorage.getItem('portfolio-theme'))).toBeNull();
  await page.emulateMedia({ colorScheme: 'light' });
  await expect.poll(() => rootBackground(page)).toBe(light);
});

test('prints with the light palette even when Dark is chosen', async ({ page }) => {
  await page.evaluate(() => localStorage.setItem('portfolio-theme', 'dark'));
  await page.emulateMedia({ media: 'print' });
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Overview', exact: true })).toBeAttached();
  expect(await page.evaluate(() => document.documentElement.dataset.theme)).toBe('dark');
  expect(await rootBackground(page)).toBe(light);
});
