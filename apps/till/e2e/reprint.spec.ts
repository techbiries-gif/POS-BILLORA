import { renderText } from '@pos-base/core';
import { test, expect } from './fixtures/seed';
import {
  dueForOneAdobo,
  largestQuickCash,
  pesos,
  ringAdoboAndPay,
  signInAndOpenShift,
} from './fixtures/flows';

test('reprint sends a REPRINT copy without opening the drawer and logs document.reprinted', async ({
  page,
  hub,
  gotoTill,
}) => {
  await signInAndOpenShift(page, gotoTill);
  await ringAdoboAndPay(page);
  const tendered = largestQuickCash(dueForOneAdobo());
  await page
    .getByRole('group', { name: 'Quick cash amounts' })
    .getByRole('button', { name: pesos(tendered) })
    .click();
  await page.getByRole('button', { name: 'Complete sale' }).click();
  await expect(page.getByTestId('change')).toBeVisible();
  await expect.poll(() => hub.prints().length).toBe(1);
  const original = hub.prints()[0];
  expect(original?.kickDrawer).toBe(true);
  await page.getByRole('button', { name: 'New sale' }).click();

  await expect(page.getByRole('combobox')).toBeFocused();
  await page.keyboard.press('F2');
  await expect(page.getByRole('heading', { name: 'Transactions' })).toBeVisible();
  await page.getByRole('button', { name: /0000000001/ }).click();
  await page.getByRole('button', { name: 'Reprint', exact: true }).click();

  await expect(page.getByTestId('receipt-preview')).toContainText('REPRINT');

  await expect.poll(() => hub.prints().length).toBe(2);
  const copy = hub.prints()[1];
  expect(copy?.sourceEventId).toBe(original?.sourceEventId);
  expect(copy?.kickDrawer).toBe(false);
  expect(copy?.doc.some((b) => b.kind === 'drawer')).toBe(false);
  expect(renderText(copy?.doc ?? [], { width: 48 }).join('\n')).toContain('REPRINT');

  await expect
    .poll(() => hub.events().filter((e) => e.type === 'document.reprinted').length)
    .toBe(1);
});
