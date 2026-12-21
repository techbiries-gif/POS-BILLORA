import { renderText } from '@pos-base/core';
import type { Page } from '@playwright/test';
import { test, expect } from './fixtures/seed';
import { ringAdoboAndPay, signInAndOpenShift } from './fixtures/flows';

async function supervisorApproves(page: Page): Promise<void> {
  const sup = page.getByRole('dialog', { name: 'Supervisor approval' });
  await sup.getByRole('button', { name: /Ben Santos/ }).click();
  for (const d of '1470') await sup.getByRole('button', { name: d, exact: true }).click();
}

async function payCash(page: Page): Promise<void> {
  await page
    .getByRole('group', { name: 'Quick cash amounts' })
    .getByRole('button', { name: /₱/ })
    .last()
    .click();
  await expect(page.getByTestId('remaining')).toHaveText('₱0.00');
  await page.getByRole('button', { name: 'Complete sale' }).click();
  await expect(page.getByTestId('change')).toBeVisible();
}

test('training sale gets a T- number, a banner receipt and no drawer; live numbering is untouched', async ({
  page,
  hub,
  gotoTill,
}) => {
  await signInAndOpenShift(page, gotoTill);
  await expect(page.getByRole('status').filter({ hasText: 'TRAINING MODE' })).toHaveCount(0);

  await page.getByRole('button', { name: 'Start training' }).click();
  await supervisorApproves(page);
  const banner = page
    .getByRole('status')
    .filter({ hasText: 'TRAINING MODE — nothing here is a real sale' });
  await expect(banner).toBeVisible();
  await expect(page.getByRole('button', { name: 'End training' })).toBeVisible();

  await page.getByRole('combobox').focus(); // focus returns to the Training button after the dialog
  await ringAdoboAndPay(page);
  await expect(banner).toBeVisible();
  await expect(page.getByText('Training total')).toBeVisible();
  await payCash(page);
  await expect(page.getByText('T-000001')).toBeVisible();

  await expect.poll(() => hub.prints().length).toBe(1);
  const training = hub.prints()[0];
  if (training === undefined) throw new Error('no print job');
  expect(training.kickDrawer).toBe(false);
  expect(training.doc.some((b) => b.kind === 'drawer')).toBe(false);
  const text = renderText(training.doc, { width: 48 }).join('\n');
  expect(text).toContain('TRAINING - NOT A SALES INVOICE');
  expect(text).toContain('T-000001');

  await page.getByRole('button', { name: 'New sale' }).click();
  await expect(page.getByRole('combobox')).toBeFocused();
  await page.getByRole('button', { name: 'End training' }).click();
  await supervisorApproves(page);
  await expect(banner).toHaveCount(0);

  await page.getByRole('combobox').focus(); // focus returns to the Training button after the dialog
  await ringAdoboAndPay(page);
  await payCash(page);
  await expect(page.getByText('0000000001')).toBeVisible();
  await expect.poll(() => hub.prints().length).toBe(2);
  const live = hub.prints()[1];
  expect(live?.kickDrawer).toBe(true);
  expect(renderText(live?.doc ?? [], { width: 48 }).join('\n')).not.toContain('TRAINING');
  expect(hub.contractErrors()).toEqual([]);
});
