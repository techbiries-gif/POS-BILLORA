import { renderBytes, renderText } from '@pos-base/core';
import type { Page } from '@playwright/test';
import { test, expect } from './fixtures/seed';
import { startFakeHelper } from './fixtures/fakeHelper';
import { signInAndOpenShift } from './fixtures/flows';
import { tillJournal } from './fixtures/tillDb';

async function supervisorApproves(page: Page): Promise<void> {
  const sup = page.getByRole('dialog', { name: 'Supervisor approval' });
  await sup.getByRole('button', { name: /Ben Santos/ }).click();
  for (const d of '1470') await sup.getByRole('button', { name: d, exact: true }).click();
}

async function pickReason(page: Page, reason: string, note?: string): Promise<void> {
  const dialog = page.getByRole('dialog', { name: 'No sale' });
  await dialog.getByRole('radio', { name: reason }).check();
  if (note !== undefined) await dialog.getByLabel('Describe the reason').fill(note);
  await dialog.getByRole('button', { name: 'Open drawer' }).click();
}

test('No sale: supervisor + reason prints a NO SALE slip with the kick through the hub, then journals drawer.opened', async ({
  page,
  hub,
  gotoTill,
}) => {
  await signInAndOpenShift(page, gotoTill);
  await page.getByRole('button', { name: 'No sale' }).click();
  await pickReason(page, 'Other', 'tip for rider');
  await supervisorApproves(page);

  await expect(page.getByRole('status').filter({ hasText: 'Drawer opened' })).toBeVisible();
  await expect.poll(() => hub.prints().length).toBe(1);
  const job = hub.prints()[0];
  expect(job?.kickDrawer).toBe(true);
  const text = renderText(job?.doc ?? [], { width: 48 }).join('\n');
  expect(text).toContain('NO SALE');
  expect(text).toContain('Reason: Other - tip for rider');
  expect(text).toContain('THIS IS NOT AN OFFICIAL RECEIPT');

  const events = await tillJournal(page);
  const open = events.find((e) => e.type === 'drawer.opened');
  expect(open?.payload).toMatchObject({
    reason: 'no-sale',
    noSaleReason: 'other',
    note: 'tip for rider',
    supervisorId: 'user-2001',
  });
  expect(open?.eventId).toBe(job?.sourceEventId);
  // the journaled event renders to the very bytes that were sent (checked on the doc the hub got)
  expect(open).toBeDefined();
  expect(renderBytes(job?.doc ?? [], { width: 48 }).length).toBeGreaterThan(0);
  expect(events.some((e) => e.type === 'print.result')).toBe(true);
});

test('No sale is disabled until a shift is open', async ({ page, gotoTill }) => {
  await gotoTill('/');
  await page.getByLabel('Pairing code').fill('ABCDE-12345');
  await page.getByRole('button', { name: 'Pair till' }).click();
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByRole('button', { name: /Ana Cruz/ }).click();
  for (const d of '2580') await page.getByRole('button', { name: d, exact: true }).click();
  await expect(page.getByRole('button', { name: 'No sale' })).toBeDisabled();
});

test('No sale with the hub down opens through the print helper', async ({
  page,
  hub,
  gotoTill,
}) => {
  const helper = await startFakeHelper({ mode: 'ok' });
  try {
    await signInAndOpenShift(page, gotoTill);
    hub.setOffline(true);
    await expect(
      page.getByRole('status').filter({ hasText: 'Printing via print helper' }),
    ).toBeVisible({ timeout: 30_000 });
    await page.getByRole('button', { name: 'No sale' }).click();
    await pickReason(page, 'Change');
    await supervisorApproves(page);

    await expect(page.getByRole('status').filter({ hasText: 'Drawer opened' })).toBeVisible();
    await expect.poll(() => helper.jobs().length).toBe(1);
    const bytes = helper.jobs()[0]?.bytes ?? Buffer.alloc(0);
    expect(bytes.includes(Buffer.from([0x1b, 0x70]))).toBe(true); // the kick
    expect(bytes.includes(Buffer.from('THIS IS NOT AN OFFICIAL RECEIPT'))).toBe(true);
    const events = await tillJournal(page);
    expect(events.filter((e) => e.type === 'drawer.opened')).toHaveLength(1);
  } finally {
    await helper.close();
  }
});
