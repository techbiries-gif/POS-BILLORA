import { test, expect } from './fixtures/seed';
import { ringAdoboAndPay, signInAndOpenShift } from './fixtures/flows';

test('sales made while the hub is down sync in order when it returns', async ({
  page,
  hub,
  gotoTill,
}) => {
  await signInAndOpenShift(page, gotoTill);
  await expect(page.getByRole('status').filter({ hasText: 'Hub connected' })).toBeVisible();
  await expect(page.getByRole('status').filter({ hasText: 'waiting' })).toHaveCount(0, {
    timeout: 15_000,
  });

  const completeCashSale = async (): Promise<void> => {
    await ringAdoboAndPay(page);
    await page.getByRole('button', { name: /Exact cash/ }).click();
    await page.getByRole('button', { name: 'Complete sale' }).click();
    await expect(page.getByTestId('change')).toBeVisible();
    // No helper while the hub is down: the receipt is queued and the till says so.
    const queued = page.getByRole('dialog', { name: 'Not printed — queued' });
    await expect(queued).toBeVisible();
    await queued.getByRole('button', { name: 'Done' }).click();
    await page.getByRole('button', { name: 'New sale' }).click();
  };

  hub.setOffline(true);
  await expect(page.getByRole('status').filter({ hasText: 'Standalone' })).toBeVisible({
    timeout: 30_000,
  });
  await completeCashSale();
  await completeCashSale();
  await completeCashSale();
  await expect(page.getByRole('status').filter({ hasText: '3 waiting' })).toBeVisible();

  hub.setOffline(false);
  await expect
    .poll(() => hub.events().filter((e) => e.type === 'sale.completed').length, { timeout: 15_000 })
    .toBe(3);
  const sales = hub.events().filter((e) => e.type === 'sale.completed');
  expect(sales.map((e) => e.seq)).toEqual([...sales.map((e) => e.seq)].sort((a, b) => a - b));
  await expect(page.getByRole('status').filter({ hasText: 'Hub connected' })).toBeVisible({
    timeout: 15_000,
  });
  await expect(page.getByRole('status').filter({ hasText: 'waiting' })).toHaveCount(0);
});
