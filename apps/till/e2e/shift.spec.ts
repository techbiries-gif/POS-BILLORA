import { test, expect } from './fixtures/seed';

// Steps: pair, device check, login Ana 2580, open shift P2,000.00, close shift and read the variance.
async function toOpenShift(
  page: import('@playwright/test').Page,
  gotoTill: (p?: string) => Promise<void>,
) {
  await gotoTill('/');
  await page.getByLabel('Pairing code').fill('ABCDE-12345');
  await page.getByRole('button', { name: 'Pair till' }).click();
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByRole('button', { name: /Ana Cruz/ }).click();
  for (const d of '2580') await page.getByRole('button', { name: d, exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Open shift' })).toBeVisible();
  for (const d of '2000') await page.getByRole('button', { name: d, exact: true }).click();
  await expect(page.getByRole('status').filter({ hasText: '₱2,000.00' })).toBeVisible();
  await page.getByRole('button', { name: 'Open shift' }).click();
}

test('open with P2,000.00, close declaring P2,000.00 shows variance P0.00', async ({
  page,
  gotoTill,
}) => {
  await toOpenShift(page, gotoTill);
  // Manager's routing exposes the close screen (e.g. a "Close shift" action on the sales screen).
  await page.getByRole('button', { name: 'Close shift' }).first().click();
  for (const d of '2000') await page.getByRole('button', { name: d, exact: true }).click();
  await page.getByRole('button', { name: 'Close shift' }).last().click();
  const variance = page.getByTestId('variance');
  await expect(variance).toContainText('Balanced');
  await expect(variance).toContainText('₱0.00');
});

test('declaring P1,950.00 shows short P50.00', async ({ page, gotoTill }) => {
  await toOpenShift(page, gotoTill);
  await page.getByRole('button', { name: 'Close shift' }).first().click();
  for (const d of '1950') await page.getByRole('button', { name: d, exact: true }).click();
  await page.getByRole('button', { name: 'Close shift' }).last().click();
  const variance = page.getByTestId('variance');
  await expect(variance).toContainText('Short');
  await expect(variance).toContainText('₱50.00');
});
