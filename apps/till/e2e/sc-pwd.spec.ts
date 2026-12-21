import { renderText } from '@pos-base/core';
import { test, expect } from './fixtures/seed';
import { signInAndOpenShift } from './fixtures/flows';

test('an SC sale prints a receipt with the holder name, ID no. and a signature line', async ({
  page,
  hub,
  gotoTill,
}) => {
  await signInAndOpenShift(page, gotoTill);

  await page.keyboard.type('open');
  await expect(page.getByRole('option', { name: /OPEN/ })).toBeVisible();
  await page.keyboard.press('Enter');
  for (const d of '1000')
    await page.getByRole('dialog').getByRole('button', { name: d, exact: true }).click();
  await page.getByRole('button', { name: 'Add item' }).click();
  await page.getByRole('radio', { name: 'TAKE OUT' }).click();
  await page.keyboard.press('F9');
  await expect(page.getByRole('heading', { name: 'Payment' })).toBeVisible();
  await expect(page.getByTestId('amount-due')).toHaveText('₱1,000.00');

  await page.getByRole('button', { name: 'SC/PWD', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Senior / PWD discount' });
  await dialog.getByLabel('ID no. holder 1').fill('SC-12345');
  await dialog.getByLabel('Name holder 1').fill('Juan dela Cruz');
  await expect(dialog.getByTestId('preview-due')).toHaveText('₱714.28');
  await dialog.getByRole('button', { name: 'Confirm' }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByTestId('amount-due')).toHaveText('₱714.28');
  await expect(page.getByRole('button', { name: /SC\/PWD ✓ 1 SC/ })).toBeVisible();

  await page.getByRole('button', { name: /Exact cash/ }).click();
  await page.getByRole('button', { name: 'Complete sale' }).click();
  await expect(page.getByTestId('change')).toBeVisible();

  await expect.poll(() => hub.prints().length).toBe(1);
  const job = hub.prints()[0];
  if (job === undefined) throw new Error('no print job');
  const text = renderText(job.doc, { width: 48 }).join('\n');
  expect(text).toContain('Juan dela Cruz');
  expect(text).toContain('SC-12345');
  expect(text).toContain('Signature:');
});
