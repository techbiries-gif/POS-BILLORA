import { sampleMaster } from '@pos-base/core/testing';
import { formatPesos, quoteCart, type Cart } from '@pos-base/core';
import type { Locator } from '@playwright/test';
import { test, expect } from './fixtures/seed';

async function activate(target: Locator): Promise<void> {
  await target.focus();
  await target.press('Enter');
}

test('line void before payment journals line.voided and drops the line from the bill', async ({
  page,
  gotoTill,
  hub,
}) => {
  await gotoTill('/');
  await page.getByLabel('Pairing code').fill('ABCDE-12345');
  await activate(page.getByRole('button', { name: 'Pair till' }));
  await activate(page.getByRole('button', { name: 'Continue' }));
  await activate(page.getByRole('button', { name: /Ana Cruz/ }));
  await page.keyboard.type('2580');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { name: 'Open shift' })).toBeVisible();
  await page.getByRole('group', { name: 'Opening float keypad' }).focus();
  await page.keyboard.type('2000');
  await page.keyboard.press('Enter');

  const search = page.getByRole('combobox');
  await expect(search).toBeFocused();
  await page.keyboard.type('adobo');
  await page.keyboard.press('Enter');
  await page.keyboard.type('rice');
  await page.keyboard.press('Enter');

  const bill = page.getByRole('list', { name: 'Bill' });
  await expect(bill.getByRole('listitem')).toHaveCount(2);

  // Select ADOBO and press Delete.
  await bill.getByRole('button', { name: /Chicken Adobo/ }).click();
  await search.focus();
  await page.keyboard.press('Delete');

  const dialog = page.getByRole('dialog', { name: 'Void line' });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Confirm void' })).toBeDisabled();
  await dialog.getByRole('radio', { name: 'Wrong item' }).check();
  await dialog.getByRole('button', { name: 'Confirm void' }).click();
  await expect(dialog).toBeHidden();

  await expect(bill.getByRole('listitem').filter({ hasText: 'Chicken Adobo' })).toContainText(
    'VOID',
  );

  // Amount due is core's answer for RICE alone (DINE IN default).
  const cart: Cart = {
    cartId: 'expected',
    salesCategoryId: 'cat-dine-in',
    diners: 1,
    lines: [{ lineId: 'b', pluId: 'plu-rice', qty: 1 }],
  };
  const due = quoteCart(cart, sampleMaster()).totals.totalDue;
  await expect(page.getByTestId('amount-due')).toHaveText(formatPesos(due, { peso: true }));

  // The hub eventually receives the line.voided event.
  await expect
    .poll(() => hub.events().filter((e) => e.type === 'line.voided').length, { timeout: 15_000 })
    .toBe(1);
});
