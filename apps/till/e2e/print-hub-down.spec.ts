import { test, expect } from './fixtures/seed';
import { startFakeHelper } from './fixtures/fakeHelper';
import { ringAdoboAndPay, signInAndOpenShift } from './fixtures/flows';

// Pair, device check, login Ana 2580, open shift, take the hub offline, ring up a cash sale,
// and expect the invoice to print through the helper with a drawer kick.
test('hub down + helper ok: a cash sale prints through the print helper', async ({
  page,
  hub,
  gotoTill,
}) => {
  const helper = await startFakeHelper({ mode: 'ok' });
  try {
    await signInAndOpenShift(page, gotoTill);

    hub.setOffline(true);
    await expect(page.getByRole('status').filter({ hasText: 'Standalone' })).toBeVisible({
      timeout: 30_000,
    });
    await expect(
      page.getByRole('status').filter({ hasText: 'Printing via print helper' }),
    ).toBeVisible();

    await ringAdoboAndPay(page);
    await page.getByRole('button', { name: /Exact cash/ }).click();
    await page.getByRole('button', { name: 'Complete sale' }).click();

    await expect.poll(() => helper.jobs().length).toBe(1);
    // the doc ends with a drawer block: ESC p (0x1b 0x70) is the drawer-kick command
    expect(helper.jobs()[0]?.bytes.includes(Buffer.from([0x1b, 0x70]))).toBe(true);
    expect(helper.contractErrors()).toEqual([]);
  } finally {
    await helper.close();
  }
});
