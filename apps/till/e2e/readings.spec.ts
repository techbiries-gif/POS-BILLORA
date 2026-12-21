import type { Page } from '@playwright/test';
import { quoteCart, renderText } from '@pos-base/core';
import { sampleMaster } from '@pos-base/core/testing';
import { test, expect } from './fixtures/seed';
import {
  dueForOneAdobo,
  largestQuickCash,
  pesos,
  ringAdoboAndPay,
  signInAndOpenShift,
} from './fixtures/flows';

// Pair, login Ana, open shift, one cash sale, F10 -> Readings -> Print X reading.
test('X reading after one cash sale shows reading no. 1 and the sale as gross, and prints', async ({
  page,
  hub,
  gotoTill,
}) => {
  await signInAndOpenShift(page, gotoTill);
  await ringAdoboAndPay(page);
  const due = dueForOneAdobo();
  const gross = quoteCart(
    {
      cartId: 'x',
      salesCategoryId: 'cat-dine-in',
      diners: 1,
      lines: [{ lineId: 'a', pluId: 'plu-adobo', qty: 1 }],
    },
    sampleMaster(),
  ).totals.grossSales;
  await page
    .getByRole('group', { name: 'Quick cash amounts' })
    .getByRole('button', { name: pesos(largestQuickCash(due)) })
    .click();
  await page.getByRole('button', { name: 'Complete sale' }).click();
  await expect(page.getByTestId('change')).toBeVisible();
  await expect.poll(() => hub.prints().length).toBe(1);
  await page.getByRole('button', { name: 'New sale' }).press('Enter');

  await expect(page.getByRole('combobox')).toBeFocused();
  await page.keyboard.press('F10');
  await expect(page.getByRole('heading', { name: 'Readings' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Run Z reading' })).toBeDisabled();
  await page.getByRole('button', { name: 'Print X reading' }).click();

  const summary = page.getByTestId('reading-summary');
  await expect(page.getByTestId('reading-no')).toHaveText('1');
  await expect(summary.getByText('Gross sales').locator('..')).toContainText(pesos(gross));

  await expect.poll(() => hub.prints().length).toBe(2);
  const job = hub.prints()[1];
  expect(job?.kickDrawer).toBe(false);
  const text = renderText(job?.doc ?? [], { width: 48 }).join('\n');
  expect(text).toContain('X READING');
});

const keypad = async (page: Page, digits: string): Promise<void> => {
  for (const d of digits) await page.getByRole('button', { name: d, exact: true }).click();
};

// Day 1 sale, close shift, the clock moves past the 05:00 cut-off: selling is blocked until the Z.
test('next-day sale is blocked until the Z reading, then allowed', async ({ page, gotoTill }) => {
  await page.clock.install({ time: new Date('2026-12-05T10:00:00.000Z') });
  await signInAndOpenShift(page, gotoTill);
  await ringAdoboAndPay(page);
  const due = dueForOneAdobo();
  await page
    .getByRole('group', { name: 'Quick cash amounts' })
    .getByRole('button', { name: pesos(largestQuickCash(due)) })
    .click();
  await page.getByRole('button', { name: 'Complete sale' }).click();
  await expect(page.getByTestId('change')).toBeVisible();
  await page.getByRole('button', { name: 'New sale' }).press('Enter');

  // End of day 1: close the shift.
  await page.getByRole('button', { name: 'Close shift' }).first().click();
  await keypad(page, '2000');
  await page.getByRole('button', { name: 'Close shift' }).last().click();
  await expect(page.getByTestId('variance')).toBeVisible();
  await page.getByRole('button', { name: 'Done' }).click();

  // Next morning, after the cut-off.
  await page.clock.setSystemTime(new Date('2026-12-06T06:00:00.000Z'));
  await expect(page.getByRole('heading', { name: 'Open shift' })).toBeVisible();
  await keypad(page, '2000');
  await page.getByRole('button', { name: 'Open shift' }).click();
  await expect(page.getByRole('heading', { name: 'Close the business day first' })).toBeVisible();
  await expect(page.getByRole('combobox')).toHaveCount(0);

  // Z is refused while a shift is open; close it from the Readings screen.
  await page.getByRole('button', { name: 'Run Z reading' }).click();
  await expect(page.getByRole('heading', { name: 'Readings' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Run Z reading' })).toBeDisabled();
  await expect(page.getByText('Close the open shift first')).toBeVisible();
  await page.getByRole('button', { name: 'Close shift' }).click();
  await keypad(page, '2000');
  await page.getByRole('button', { name: 'Close shift' }).last().click();
  await page.getByRole('button', { name: 'Done' }).click();

  await page.getByRole('button', { name: 'Readings' }).click();
  await expect(page.getByTestId('z-date')).toHaveText('Close business day 2026-12-05');
  await page.getByRole('button', { name: 'Run Z reading' }).click();
  const confirm = page.getByRole('dialog', { name: 'Run the Z reading?' });
  await expect(confirm).toContainText("It can't be undone.");
  await confirm.getByRole('button', { name: 'Close business day' }).click();
  const sup = page.getByRole('dialog', { name: 'Supervisor approval' });
  await sup.getByRole('button', { name: /Ben Santos/ }).click();
  for (const d of '1470') await sup.getByRole('button', { name: d, exact: true }).click();

  await expect(page.getByTestId('z-counter')).toHaveText('1');
  await expect(page.getByTestId('reset-counter')).toHaveText('0');
  await expect(page.getByTestId('z-result')).toContainText('Old grand total');

  // New day is open: open a shift and sell.
  await page.getByRole('button', { name: 'Back' }).click();
  await expect(page.getByRole('heading', { name: 'Open shift' })).toBeVisible();
  await keypad(page, '2000');
  await page.getByRole('button', { name: 'Open shift' }).click();
  await expect(page.getByRole('combobox')).toBeVisible();
});
