import { test, expect } from './fixtures/seed';
import { startFakeHelper, type FakeHelper } from './fixtures/fakeHelper';
import { renderBytes } from '@pos-base/core';

async function toDeviceCheck(
  page: import('@playwright/test').Page,
  gotoTill: (p?: string) => Promise<void>,
): Promise<void> {
  await gotoTill('/');
  await page.getByLabel('Pairing code').fill('ABCDE-12345');
  await page.getByRole('button', { name: 'Pair till' }).click();
  await expect(page.getByRole('heading', { name: 'Device check' })).toBeVisible();
}

test.describe('device check', () => {
  let helper: FakeHelper | null = null;
  test.afterEach(async () => {
    await helper?.close();
    helper = null;
  });

  test('finds the print helper and sends one test job through it', async ({
    page,
    hub,
    gotoTill,
  }) => {
    helper = await startFakeHelper({ mode: 'ok' });
    await toDeviceCheck(page, gotoTill);
    await expect(page.getByText('OK — Hub reachable')).toBeVisible();
    await expect(page.getByText('OK — Print helper found')).toBeVisible();

    const testPrint = page.getByRole('button', { name: 'Test print through helper' });
    await expect(testPrint).toBeEnabled(); // waits for store settings (the receipt printer) to arrive
    await testPrint.click();
    await expect(page.getByText('Test print sent through the helper')).toBeVisible();

    expect(helper.jobs()).toHaveLength(1);
    const job = helper.jobs()[0];
    expect(job?.printer).toEqual({ host: '192.168.1.50', port: 9100 });
    expect(
      job?.bytes.equals(
        Buffer.from(
          renderBytes([{ kind: 'text', text: 'pos-base test print' }, { kind: 'cut' }], {
            width: 48,
          }),
        ),
      ),
    ).toBe(true);
    expect(helper.contractErrors()).toEqual([]);
    expect(hub.contractErrors()).toEqual([]);
  });

  test('reports a missing helper but still lets you continue', async ({ page, gotoTill }) => {
    helper = await startFakeHelper({ mode: 'absent' });
    await toDeviceCheck(page, gotoTill);
    await expect(page.getByText('Problem — Print helper not found')).toBeVisible();
    await page.getByRole('button', { name: 'Continue' }).click();
    await expect(page.getByRole('heading', { name: 'Login' })).toBeVisible();
  });

  test('flags an out-of-date helper', async ({ page, gotoTill }) => {
    helper = await startFakeHelper({ mode: 'ok', version: '0.1.0' });
    await toDeviceCheck(page, gotoTill);
    await expect(page.getByText('Problem — Print helper is out of date')).toBeVisible();
  });
});
