import { renderText, quoteCart, type Cart } from '@pos-base/core';
import { sampleMaster } from '@pos-base/core/testing';
import { test, expect } from './fixtures/seed';
import { largestQuickCash, pesos, signInAndOpenShift } from './fixtures/flows';

test('refund one of two sold items: supervisor, reason, cash back, slip printed, list says Refunded 1', async ({
  page,
  hub,
  gotoTill,
}) => {
  await signInAndOpenShift(page, gotoTill);

  await page.keyboard.type('2*adobo');
  await expect(page.getByRole('option', { name: /ADOBO/ })).toBeVisible();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('list', { name: 'Bill' }).getByRole('listitem')).toHaveCount(1);
  await page.keyboard.press('F9');
  await expect(page.getByRole('heading', { name: 'Payment' })).toBeVisible();

  const cart: Cart = {
    cartId: 'expected',
    salesCategoryId: 'cat-dine-in',
    diners: 1,
    lines: [{ lineId: 'a', pluId: 'plu-adobo', qty: 2 }],
  };
  const due = quoteCart(cart, sampleMaster()).totals.totalDue;
  await page
    .getByRole('group', { name: 'Quick cash amounts' })
    .getByRole('button', { name: pesos(largestQuickCash(due)) })
    .click();
  await page.getByRole('button', { name: 'Complete sale' }).click();
  await expect(page.getByTestId('change')).toBeVisible();
  await expect.poll(() => hub.prints().length).toBe(1);
  await page.getByRole('button', { name: 'New sale' }).click();

  await expect(page.getByRole('combobox')).toBeFocused();
  await page.keyboard.press('F2');
  await expect(page.getByRole('heading', { name: 'Transactions' })).toBeVisible();
  await page.getByRole('button', { name: /0000000001/ }).click();
  await page.getByRole('button', { name: 'Refund…' }).click();

  await expect(page.getByRole('heading', { name: 'Refund', exact: true })).toBeVisible();
  await page.getByRole('button', { name: /^More/ }).click();
  await page.getByRole('radio', { name: 'Damaged' }).check();
  await page.getByRole('radio', { name: 'Cash', exact: true }).check();
  await page.getByRole('button', { name: /^Refund ₱/ }).click();

  const sup = page.getByRole('dialog', { name: 'Supervisor approval' });
  await sup.getByRole('button', { name: /Ben Santos/ }).click();
  for (const d of '1470') await sup.getByRole('button', { name: d, exact: true }).click();

  await expect(page.getByRole('heading', { name: 'Refund recorded' })).toBeVisible();
  await expect(page.getByTestId('receipt-preview')).toContainText('REFUND SLIP');
  await page.getByRole('button', { name: 'Done' }).click();

  await expect(
    page.getByRole('status').filter({ hasText: 'refund slip 0000000001' }),
  ).toBeVisible();
  await expect(
    page.getByRole('button', { name: /^(?!Reprint).*0000000001/ }).first(),
  ).toContainText('Refunded 1');

  await expect.poll(() => hub.prints().length).toBe(2);
  const slip = hub.prints()[1];
  const text = renderText(slip?.doc ?? [], { width: 48 }).join('\n');
  expect(text).toContain('REFUND SLIP');
  expect(slip?.kickDrawer).toBe(true);
});
