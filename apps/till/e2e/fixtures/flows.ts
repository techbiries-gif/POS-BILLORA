import type { Page } from '@playwright/test';
import { expect } from '@playwright/test';
import { sampleMaster } from '@pos-base/core/testing';
import { formatPesos, quoteCart, suggestCash, type Cart, type Centavos } from '@pos-base/core';

/** Pair, pass the device check, sign in as cashier Ana (2580) and open a P2,000.00 shift. */
export async function signInAndOpenShift(
  page: Page,
  gotoTill: (path?: string) => Promise<void>,
): Promise<void> {
  await gotoTill('/');
  await page.getByLabel('Pairing code').fill('ABCDE-12345');
  await page.getByRole('button', { name: 'Pair till' }).click();
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByRole('button', { name: /Ana Cruz/ }).click();
  for (const d of '2580') await page.getByRole('button', { name: d, exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Open shift' })).toBeVisible();
  for (const d of '2000') await page.getByRole('button', { name: d, exact: true }).click();
  await page.getByRole('button', { name: 'Open shift' }).click();
  await expect(page.getByRole('combobox')).toBeFocused();
}

/** Core's own due for one DINE IN Chicken Adobo (the sales screen's default category). */
export function dueForOneAdobo(): Centavos {
  const cart: Cart = {
    cartId: 'expected',
    salesCategoryId: 'cat-dine-in',
    diners: 1,
    lines: [{ lineId: 'a', pluId: 'plu-adobo', qty: 1 }],
  };
  return quoteCart(cart, sampleMaster()).totals.totalDue;
}

export const pesos = (c: Centavos): string => formatPesos(c, { peso: true });

export const largestQuickCash = (due: Centavos): Centavos => {
  const all = suggestCash(due);
  const last = all[all.length - 1];
  if (last === undefined) throw new Error('no suggestion');
  return last;
};

/** Ring up one ADOBO from the keyboard and open the payment screen. */
export async function ringAdoboAndPay(page: Page): Promise<void> {
  await expect(page.getByRole('combobox')).toBeFocused();
  await page.keyboard.type('adobo');
  await expect(page.getByRole('option', { name: /ADOBO/ })).toBeVisible();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('list', { name: 'Bill' }).getByRole('listitem')).toHaveCount(1);
  await page.keyboard.press('F9');
  await expect(page.getByRole('heading', { name: 'Payment' })).toBeVisible();
}
