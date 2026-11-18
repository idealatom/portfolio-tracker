import type { Page } from '@playwright/test';

export async function openAssetFilters(page: Page) {
  const toggle = page.getByRole('button', { name: /^Filters & sorting(?: · \d+)?$/ });
  await page.locator('.filter-toggle').waitFor({ state: 'attached' });
  if (await toggle.isVisible() && await toggle.getAttribute('aria-expanded') === 'false') await toggle.click();
}

export async function setAssetSort(page: Page, label: string, order?: 'Ascending' | 'Descending') {
  await openAssetFilters(page);
  await page.getByRole('combobox', { name: 'Sort by', exact: true }).click();
  await page.getByRole('option', { name: label, exact: true }).click();
  if (order) {
    await page.getByRole('combobox', { name: 'Order', exact: true }).click();
    await page.getByRole('option', { name: order, exact: true }).click();
  }
}
