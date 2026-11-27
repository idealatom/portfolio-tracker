import { expect, type Locator, type Page } from '@playwright/test';

// The asset list sorts from its table headings, and on a phone from one Sort by menu.
const phone = (page: Page) => page.viewportSize()!.width <= 680;
const openMenu = async (page: Page) => {
  await page.getByRole('button', { name: /^Sort by / }).filter({ visible: true }).click();
  return page.getByRole('menu');
};

/** Sorts the asset list by a column; choosing the current one again reverses it. */
export async function sortAssets(page: Page, name: string) {
  if (!phone(page)) return page.getByRole('button', { name, exact: true }).filter({ visible: true }).click();
  await (await openMenu(page)).getByRole('menuitem', { name, exact: true }).click();
}

/** Checks a column's sort without choosing it; on a phone the menu opens for the check and closes after. */
export async function checkAssetSort(page: Page, name: string, check: (sort: Locator) => Promise<void>) {
  if (!phone(page)) return check(page.getByRole('button', { name, exact: true }).filter({ visible: true }));
  const menu = await openMenu(page);
  await check(menu.getByRole('menuitem', { name, exact: true }));
  await page.keyboard.press('Escape');
  await expect(menu).toBeHidden();
}
