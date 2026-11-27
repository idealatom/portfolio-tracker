import { expect, type Locator, type Page } from '@playwright/test';

// An account dialog shows its actions as buttons beside the title, and on a phone as items of one menu.
const phone = (page: Page) => page.viewportSize()!.width <= 700;
const menuOf = async (dialog: Locator) => {
  await dialog.getByRole('button', { name: 'Account actions', exact: true }).click();
  return dialog.page().getByRole('menu');
};

/** Chooses an account dialog's action. The menu's Delete… ends in an ellipsis, so its items match by prefix. */
export async function chooseAccountAction(dialog: Locator, name: string) {
  if (!phone(dialog.page())) return dialog.getByRole('button', { name, exact: true }).click();
  await (await menuOf(dialog)).getByRole('menuitem', { name }).click();
}

/** Checks an account dialog's action without choosing it; on a phone the menu opens for the check and closes after. */
export async function checkAccountAction(dialog: Locator, name: string, check: (action: Locator) => Promise<void>) {
  if (!phone(dialog.page())) return check(dialog.getByRole('button', { name, exact: true }));
  const menu = await menuOf(dialog);
  await check(menu.getByRole('menuitem', { name }));
  await dialog.page().keyboard.press('Escape');
  await expect(menu).toBeHidden();
  await expect(dialog).toBeVisible();
}
