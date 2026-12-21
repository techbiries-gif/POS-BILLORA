import { test, expect } from './fixtures/seed';
import { startFakeHelper } from './fixtures/fakeHelper';
import { ringAdoboAndPay, signInAndOpenShift } from './fixtures/flows';

// The hub (which also serves the till's files) goes away entirely; the till must still load from the
// service-worker cache, log in from the cached menu, sell, and print through the local helper.
// We stop the fake hub's static files instead of context.setOffline(true) because Chromium's offline
// emulation would also block the 127.0.0.1:9123 print helper.
test('offline reload: login renders from the service-worker cache and a sale prints via the helper', async ({
  page,
  hub,
  gotoTill,
}) => {
  const helper = await startFakeHelper({ mode: 'ok' });
  try {
    await signInAndOpenShift(page, gotoTill);

    // wait for the worker to install and control the page (precache complete)
    await page.evaluate(async () => {
      await navigator.serviceWorker.ready;
    });
    await page.reload();
    await expect
      .poll(() => page.evaluate(() => navigator.serviceWorker.controller !== null))
      .toBe(true);

    hub.setOffline(true);
    hub.setStaticOffline(true);

    await page.reload();
    await page.getByRole('button', { name: 'Continue' }).click(); // device check
    await page.getByRole('button', { name: /Ana Cruz/ }).click();
    for (const d of '2580') await page.getByRole('button', { name: d, exact: true }).click();
    await expect(page.getByRole('combobox')).toBeFocused(); // shift is already open

    await ringAdoboAndPay(page);
    await page.getByRole('button', { name: /Exact cash/ }).click();
    await page.getByRole('button', { name: 'Complete sale' }).click();
    await expect(page.getByTestId('change')).toBeVisible();
    await expect.poll(() => helper.jobs().length).toBe(1);
  } finally {
    await helper.close();
  }
});

test('an iPad is refused with a clear message and never reaches pairing', async ({
  browser,
  hub,
}) => {
  const context = await browser.newContext({
    userAgent:
      'Mozilla/5.0 (iPad; CPU OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1',
  });
  const page = await context.newPage();
  await page.goto(hub.origin);
  await expect(page.getByRole('alert')).toContainText("This device can't be used as a till.");
  await expect(page.getByText('Use a PC')).toBeVisible();
  await expect(page.getByLabel('Pairing code')).toHaveCount(0);
  await context.close();
});
