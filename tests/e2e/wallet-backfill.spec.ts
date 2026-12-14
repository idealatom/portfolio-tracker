import { test, expect } from '@playwright/test';
import { createSnapshot } from '../../src/lib/domain/history.ts';
import type { PortfolioData } from '../../src/lib/domain/types.ts';

test('preview, extend, inspect and undo an on-chain portfolio history', async ({ page }, info) => {
  const now = Date.now(),
    day = 86400000;
  const id = crypto.randomUUID(),
    ownerId = '00000000-0000-4000-8000-000000000001';
  const first = new Date(now - 14 * day).toISOString();
  const state: PortfolioData = {
    accounts: [
      {
        id,
        ownerId,
        name: 'Main wallet',
        source: 'debank',
        kind: 'evm',
        address: '0x' + '1'.repeat(40),
        archived: false,
        detailComplete: true,
        stale: false,
        observationId: crypto.randomUUID(),
        totalObservedAt: first,
        totalValueUsd: '81450',
        valuationMode: 'account_total',
        version: 1
      }
    ],
    positions: [],
    observations: [],
    instruments: [],
    quotes: [],
    snapshots: [],
    settings: { timezone: 'UTC', observationStartedAt: first }
  };
  for (let i = 0; i <= 14; i++) {
    const timestamp = new Date(now - (14 - i) * day).toISOString();
    state.accounts[0].totalValueUsd = String(Math.round(78800 + Math.sin(i * 2) * 1800 + i * 130));
    state.snapshots.push(
      createSnapshot(state, { id: crypto.randomUUID(), ownerId, timestamp, reason: 'daily', idempotencyKey: String(i) })
    );
  }
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('/');
  await page.evaluate((data) => sessionStorage.setItem('portfolio-demo', JSON.stringify({ state: data, version: 1 })), state);
  await page.reload();
  const panel = page.locator('.chart-panel').first();
  const open = page.getByRole('button', { name: 'Backfill all wallets' });
  await expect(open).toBeVisible();
  await panel.getByRole('button', { name: 'ALL', exact: true }).click();
  const shot = async (name: string) => {
    await page.evaluate(() => document.fonts.ready);
    await page.addStyleTag({ content: '.skip-link:not(:focus){visibility:hidden}' });
    await (name === 'preview' ? panel.locator('.scan') : panel).screenshot({
      path: info.outputPath(name + '.png'),
      animations: 'disabled',
      scale: 'css'
    });
  };
  await shot('before');
  await open.click();
  await page.getByRole('button', { name: 'Preview history' }).click();
  await expect(panel.getByText('Preview ready')).toBeVisible();
  await shot('preview');
  await page.getByRole('button', { name: 'Apply history' }).click();
  await expect(panel.getByRole('button', { name: 'Reconstructed' })).toHaveAttribute('aria-pressed', 'true');
  await open.click();
  await expect(panel.getByText(/Dotted:/)).toBeVisible();
  await shot('after');
  await panel.getByRole('button', { name: 'Recorded', exact: true }).click();
  await expect(panel.getByText(/Dotted:/)).not.toBeVisible();
  await panel.getByRole('button', { name: 'Reconstructed' }).click();
  await open.click();
  await page.getByRole('button', { name: 'Undo backfill' }).click();
  await expect(panel.getByRole('button', { name: 'Recorded', exact: true })).toHaveCount(0);
  expect(errors).toEqual([]);
});
