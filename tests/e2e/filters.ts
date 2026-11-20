import type { Page } from '@playwright/test';

export async function openAssetFilters(page: Page) {
  const toggle = page.getByRole('button', { name: /^Filters & sorting(?: · \d+)?$/ });
  await page.locator('.filter-toggle').waitFor({ state: 'attached' });
  if (await toggle.isVisible() && await toggle.getAttribute('aria-expanded') === 'false') await toggle.click();
}
