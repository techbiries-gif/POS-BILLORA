import { renderText } from '@pos-base/core';
import { test, expect } from './fixtures/seed';
import {
  dueForOneAdobo,
  largestQuickCash,
  pesos,
  ringAdoboAndPay,
  signInAndOpenShift,
} from './fixtures/flows';

test('voiding a paid sale needs a supervisor and reason, prints a void slip, marks it Voided', async ({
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
  await page.getByRole('button', { name: 'New sale' }).click();

  await expect(page.getByRole('combobox')).toBeFocused();
  await page.keyboard.press('F2');
  await expect(page.getByRole('heading', { name: 'Transactions' })).toBeVisible();
  await page.getByRole('button', { name: /0000000001/ }).click();
  await page.getByRole('button', { name: 'Void sale' }).click();

  const dialog = page.getByRole('dialog', { name: 'Void sale' });
  await dialog.getByRole('radio', { name: 'Customer changed order' }).check();
  await dialog.getByRole('button', { name: 'Confirm void' }).click();

  const sup = page.getByRole('dialog', { name: 'Supervisor approval' });
  await sup.getByRole('button', { name: /Ben Santos/ }).click();
  for (const d of '1470') await sup.getByRole('button', { name: d, exact: true }).click();

  await expect(page.getByRole('status').filter({ hasText: 'void slip 0000000001' })).toBeVisible();
  await expect(
    page.getByRole('button', { name: /^(?!Reprint).*0000000001/ }).first(),
  ).toContainText('Voided');

  await expect.poll(() => hub.prints().length).toBe(2);
  const slip = hub.prints()[1];
  const text = renderText(slip?.doc ?? [], { width: 48 }).join('\n');
  expect(text).toContain('VOID SLIP');
  expect(slip?.kickDrawer).toBe(true);
});
