import { expect, test, type Page } from '@playwright/test';

type Marked = Window & { loadedBefore?: true };

const errors = new WeakMap<Page, string[]>();
test.beforeEach(({ page }) => {
  const messages: string[] = [];
  errors.set(page, messages);
  page.on('pageerror', (error) => messages.push(error.message));
});
test.afterEach(({ page }) => { expect(errors.get(page)).toEqual([]); });

/** Serves another build's version, as after a deploy, and lets the tab look for it as it does when it regains focus. */
async function deploy(page: Page) {
  // A global set on the running page disappears only with a full page load.
  await page.evaluate(() => { (window as Marked).loadedBefore = true; });
  await page.route('**/_app/version.json', route => route.fulfill({ json: { version: 'next' } }));
  const reload = page.getByRole('region', { name: 'Notifications' }).getByRole('status').filter({ hasText: 'Update available' })
    .getByRole('button', { name: 'Reload', exact: true });
  // A check the page started on load, before the new version was served, may still be running and answer this focus too.
  await expect(async () => {
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await expect(reload).toBeVisible({ timeout: 500 });
  }).toPass();
}
const loadedBefore = (page: Page) => page.evaluate(() => (window as Marked).loadedBefore);
/** Runs `act` and waits for the full page load it causes; a move within the app fires no `load`. */
async function loadsFully(page: Page, act: () => Promise<unknown>) {
  await Promise.all([page.waitForEvent('load', { timeout: 5000 }), act()]);
  expect(await loadedBefore(page)).toBeUndefined();
}

test('a new build is offered in a toast and loads on the next move to another section', async ({ page }) => {
  await page.goto('/accounts');
  await deploy(page);
  await loadsFully(page, () => page.getByRole('link', { name: 'Assets', exact: true }).click());
  await expect(page).toHaveURL(/\/assets$/);
});

test('a dialog with unsaved changes keeps the new build from loading until the changes are discarded', async ({ page }) => {
  // The app asks in its own dialog; a full page load started too early would reach the browser's native leave prompt.
  const native: string[] = [];
  page.on('dialog', dialog => { native.push(dialog.type()); void dialog.dismiss(); });
  await page.goto('/');
  await page.getByRole('link', { name: 'Accounts', exact: true }).click();
  await expect(page).toHaveURL(/\/accounts$/);
  await deploy(page);
  await page.getByRole('button', { name: 'Add account', exact: false }).first().click();
  await page.getByLabel('Account name', { exact: true }).fill('Draft account');
  await page.goBack();
  const ask = page.getByRole('dialog', { name: 'Discard changes?' });
  await expect(ask).toBeVisible();
  expect(await loadedBefore(page)).toBe(true);
  await loadsFully(page, () => ask.getByRole('button', { name: 'Discard', exact: true }).click());
  await expect(page).toHaveURL(/\/$/);
  expect(native).toEqual([]);
});
