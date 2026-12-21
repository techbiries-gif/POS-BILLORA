import { test, expect } from './fixtures/seed';
import {
  dueForOneAdobo,
  largestQuickCash,
  pesos,
  ringAdoboAndPay,
  signInAndOpenShift,
} from './fixtures/flows';

test('a cash sale is journaled, shows change, and the hub gets one print job with a drawer kick', async ({
  page,
  hub,
  gotoTill,
}) => {
  await signInAndOpenShift(page, gotoTill);
  await ringAdoboAndPay(page);

  const due = dueForOneAdobo();
  await expect(page.getByTestId('amount-due')).toHaveText(pesos(due));

  const tendered = largestQuickCash(due);
  await page
    .getByRole('group', { name: 'Quick cash amounts' })
    .getByRole('button', { name: pesos(tendered) })
    .click();
  await expect(page.getByTestId('remaining')).toHaveText('₱0.00');
  await page.getByRole('button', { name: 'Complete sale' }).click();

  const change = page.getByTestId('change');
  await expect(change).toBeVisible();
  await expect(change).toContainText(pesos((tendered - due) as typeof due));
  await expect(page.getByText('0000000001')).toBeVisible();

  await expect.poll(() => hub.prints().length).toBe(1);
  const job = hub.prints()[0];
  expect(job?.kickDrawer).toBe(true);
  expect(job?.doc.some((b) => b.kind === 'drawer')).toBe(true);

  // "New sale" (Enter) returns to an empty bill; no unprinted banner once the hub printed it.
  await page.getByRole('button', { name: 'New sale' }).press('Enter');
  await expect(page.getByRole('combobox')).toBeFocused();
  await expect(page.getByRole('list', { name: 'Bill' })).not.toContainText('Chicken Adobo');
  await expect(page.getByText(/saved — not printed/)).toHaveCount(0);
});
