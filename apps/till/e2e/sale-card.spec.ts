import { test, expect } from './fixtures/seed';
import { ringAdoboAndPay, signInAndOpenShift } from './fixtures/flows';

test('a card sale needs a reference and prints with no drawer kick', async ({
  page,
  hub,
  gotoTill,
}) => {
  await signInAndOpenShift(page, gotoTill);
  await ringAdoboAndPay(page);

  await page.getByRole('button', { name: 'Card' }).click();
  await page.getByRole('button', { name: 'Add payment' }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'needs a reference' })).toBeVisible();

  await page.getByLabel('Reference').fill('123456');
  await page.getByRole('button', { name: 'Add payment' }).click();
  await expect(page.getByTestId('remaining')).toHaveText('₱0.00');
  await page.getByRole('button', { name: 'Complete sale' }).click();
  await expect(page.getByTestId('change')).toContainText('₱0.00');

  await expect.poll(() => hub.prints().length).toBe(1);
  const job = hub.prints()[0];
  expect(job?.kickDrawer).toBe(false);
  expect(job?.doc.some((b) => b.kind === 'drawer')).toBe(false);
  expect(hub.contractErrors()).toEqual([]);
});
