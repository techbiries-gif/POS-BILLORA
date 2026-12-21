import type { Page } from '@playwright/test';
import { test, expect } from './fixtures/seed';
import { ringAdoboAndPay, signInAndOpenShift } from './fixtures/flows';
import { tillJournal, tillOutboxCount } from './fixtures/tillDb';

test.use({
  hubOptions: {
    pairingCodes: { 'ABCDE-12345': { tillId: 'till-1' }, 'FGHIJ-67890': { tillId: 'till-1' } },
  },
});

const RETIRED = 'This till has been retired. All its sales have been sent.';

async function completeCashSale(page: Page, queuedDialog = true): Promise<void> {
  await ringAdoboAndPay(page);
  await page.getByRole('button', { name: /Exact cash/ }).click();
  await page.getByRole('button', { name: 'Complete sale' }).click();
  await expect(page.getByTestId('change')).toBeVisible();
  if (queuedDialog) {
    const queued = page.getByRole('dialog', { name: 'Not printed — queued' });
    await expect(queued).toBeVisible();
    await queued.getByRole('button', { name: 'Done' }).click();
  }
  await page.getByRole('button', { name: 'New sale' }).click();
}

/** Reload (the till re-reads master data at boot) and sign in again; the open shift survives. */
async function reloadAndLogin(page: Page): Promise<void> {
  await page.reload();
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByRole('button', { name: /Ana Cruz/ }).click();
  for (const d of '2580') await page.getByRole('button', { name: d, exact: true }).click();
}

async function closeShift(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Close shift' }).first().click();
  for (const d of '2000') await page.getByRole('button', { name: d, exact: true }).click();
  await page.getByRole('button', { name: 'Close shift' }).last().click();
}

test('a retiring till refuses new sales, then seals and shows the retired block', async ({
  page,
  hub,
  gotoTill,
}) => {
  await signInAndOpenShift(page, gotoTill);
  await completeCashSale(page, false);
  await expect.poll(() => tillOutboxCount(page), { timeout: 20_000 }).toBe(0);
  await expect.poll(() => Object.keys(hub.heads()).length, { timeout: 10_000 }).toBe(1);
  expect(hub.heads()['till-1']?.unsentSales).toBe(0);

  hub.setTillStatus('till-1', 'retiring');
  await reloadAndLogin(page);

  await expect(page.getByText('This till is being retired. No new sales.')).toBeVisible({
    timeout: 15_000,
  });
  await expect(page.getByText('Close the shift to finish retiring this till.')).toBeVisible();
  await expect(page.getByRole('combobox')).toBeDisabled();

  await closeShift(page);
  await expect(page.getByRole('heading', { name: RETIRED })).toBeVisible({ timeout: 20_000 });
  await expect(page.getByRole('combobox')).toHaveCount(0);

  const journal = await tillJournal(page);
  expect(journal.filter((e) => e.type === 'till.retired')).toHaveLength(1);
  expect(journal.at(-1)?.type).toBe('till.retired');
  expect(hub.events().filter((e) => e.type === 'till.retired')).toHaveLength(1);
  expect(hub.contractErrors()).toEqual([]);

  // A reload keeps the final block and adds nothing.
  await page.reload();
  await expect(page.getByRole('heading', { name: RETIRED })).toBeVisible({ timeout: 15_000 });
  expect(await tillJournal(page)).toHaveLength(journal.length);
});

test('revoked while retiring: re-pairs, sends its unsent sales, then seals', async ({
  page,
  hub,
  gotoTill,
}) => {
  await signInAndOpenShift(page, gotoTill);
  await expect(page.getByRole('status').filter({ hasText: 'Hub connected' })).toBeVisible();
  hub.setOffline(true);
  await expect(page.getByRole('status').filter({ hasText: 'Standalone' })).toBeVisible({
    timeout: 30_000,
  });
  await completeCashSale(page);
  await expect(page.getByRole('status').filter({ hasText: '1 waiting' })).toBeVisible();

  hub.setTillStatus('till-1', 'retiring');
  hub.revokeTill('till-1');
  hub.setOffline(false);

  const heading = page.getByRole('heading', { name: 'This till needs to be paired again' });
  await expect(heading).toBeVisible({ timeout: 30_000 });
  await page.getByLabel('Pairing code').fill('fghij67890');
  await page.getByRole('button', { name: 'Pair till' }).click();
  await expect(heading).toHaveCount(0, { timeout: 15_000 });
  await expect
    .poll(() => hub.events().filter((e) => e.type === 'sale.completed').length, { timeout: 20_000 })
    .toBe(1);
  await expect.poll(() => tillOutboxCount(page), { timeout: 15_000 }).toBe(0);
  expect(hub.heads()['till-1']?.unsentSales).toBe(0);

  await reloadAndLogin(page);
  await expect(page.getByText('This till is being retired. No new sales.')).toBeVisible({
    timeout: 15_000,
  });
  await closeShift(page);
  await expect(page.getByRole('heading', { name: RETIRED })).toBeVisible({ timeout: 20_000 });
  expect(hub.events().filter((e) => e.type === 'till.retired')).toHaveLength(1);
  expect(await tillJournal(page).then((j) => j.at(-1)?.type)).toBe('till.retired');
  expect(hub.contractErrors()).toEqual([]);
});
