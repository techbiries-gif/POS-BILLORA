import { sampleMaster } from '@pos-base/core/testing';
import { formatPesos, quoteCart, type Cart } from '@pos-base/core';
import type { Locator } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { test, expect } from './fixtures/seed';

/** Keyboard-only "click": focus the control and press Enter. */
async function activate(target: Locator): Promise<void> {
  await target.focus();
  await target.press('Enter');
}

test('a bill is completed with the keyboard only', async ({ page, gotoTill }) => {
  await gotoTill('/');
  await page.getByLabel('Pairing code').fill('ABCDE-12345');
  await activate(page.getByRole('button', { name: 'Pair till' }));
  await activate(page.getByRole('button', { name: 'Continue' }));

  // Login: pick the cashier, type the PIN on the keyboard.
  await activate(page.getByRole('button', { name: /Ana Cruz/ }));
  await page.keyboard.type('2580');
  await page.keyboard.press('Enter');

  // Open shift: focus the keypad, type 2000, Enter.
  await expect(page.getByRole('heading', { name: 'Open shift' })).toBeVisible();
  await page.getByRole('group', { name: 'Opening float keypad' }).focus();
  await page.keyboard.type('2000');
  await page.keyboard.press('Enter');

  // Sales: the search is already focused.
  const search = page.getByRole('combobox');
  await expect(search).toBeFocused();
  await page.keyboard.type('adobo');
  await expect(page.getByRole('option', { name: /ADOBO/ })).toBeVisible();
  await page.keyboard.press('Enter');
  await page.keyboard.type('2*rice');
  await expect(search).toHaveValue('rice');
  await page.keyboard.press('Enter');

  const bill = page.getByRole('list', { name: 'Bill' });
  await expect(bill.getByRole('listitem')).toHaveCount(2);
  await expect(bill).toContainText('Chicken Adobo');
  await expect(bill).toContainText('Steamed Rice');

  // The expected amount is core's own answer for the same bill (DINE IN is the default category).
  const master = sampleMaster();
  const cart: Cart = {
    cartId: 'expected',
    salesCategoryId: 'cat-dine-in',
    diners: 1,
    lines: [
      { lineId: 'a', pluId: 'plu-adobo', qty: 1 },
      { lineId: 'b', pluId: 'plu-rice', qty: 2 },
    ],
  };
  const due = quoteCart(cart, master).totals.totalDue;
  await expect(page.getByTestId('amount-due')).toHaveText(formatPesos(due, { peso: true }));

  const axe = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag22aa']).analyze();
  expect(axe.violations).toEqual([]);

  await page.keyboard.press('F9');
  await expect(page.getByRole('heading', { name: 'Payment' })).toBeVisible();
});
