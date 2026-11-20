import { expect, test, type Page } from '@playwright/test';

const errors = new WeakMap<Page, string[]>();
test.beforeEach(({ page }) => {
  const messages: string[] = [];
  errors.set(page, messages);
  page.on('pageerror', (error) => messages.push(error.message));
});
test.afterEach(({ page }) => { expect(errors.get(page)).toEqual([]); });

const toast = (page: Page, text: string) => page.getByRole('region', { name: 'Notifications' }).getByRole('status').filter({ hasText: text });

test('a toast stays visible and closable above an open dialog', async ({ page }) => {
  await page.goto('/assets');
  await page.getByRole('button', { name: 'Add asset', exact: false }).first().click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('heading', { name: 'Add account' })).toBeVisible();
  const hint = toast(page, 'Add a manual account before adding your first asset.');
  await expect(hint).toBeVisible();
  await expect(dialog.getByRole('region', { name: 'Notifications' })).toHaveCount(1);
  await hint.getByRole('button', { name: 'Dismiss notification' }).click();
  await expect(hint).toBeHidden();
  await expect(dialog).toBeVisible();
});

test('a finished action shows a toast without moving the page and the toast closes itself', async ({ page }) => {
  await page.goto('/accounts');
  const heading = page.getByRole('heading', { level: 1 });
  const before = await heading.boundingBox();
  await page.getByRole('button', { name: 'Add account', exact: false }).first().click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Account name', { exact: true }).fill('Everyday bank');
  await dialog.getByRole('button', { name: 'Add account', exact: true }).click();
  await expect(dialog).toBeHidden();
  const saved = toast(page, 'Account saved.');
  await expect(saved).toBeVisible();
  expect(await heading.boundingBox()).toEqual(before);
  const box = (await saved.boundingBox())!;
  const viewport = page.viewportSize()!;
  expect(box.x + box.width).toBeGreaterThan(viewport.width - 40);
  expect(box.y + box.height).toBeGreaterThan(viewport.height / 2);
  await expect(saved).toBeHidden({ timeout: 8000 });
});

test('an account form error uses a toast and keeps the draft open', async ({ page }) => {
  await page.goto('/accounts');
  await page.getByRole('button', { name: 'Add account', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Add account' });
  const name = dialog.getByLabel('Account name', { exact: true });
  await name.fill('   ');
  await dialog.getByRole('button', { name: 'Add account', exact: true }).click();
  const error = dialog.getByRole('region', { name: 'Notifications' }).getByRole('alert');
  await expect(error).toContainText('Enter an account name');
  await error.getByRole('button', { name: 'Dismiss notification' }).click();
  await expect(dialog).toBeVisible();
  await expect(name).toHaveValue('   ');
});
