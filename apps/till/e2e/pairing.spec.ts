import { test, expect } from './fixtures/seed';
import { sealedDay } from './fixtures/events';

test('unpaired till pairs with a code, passes device check, reaches login, and stays paired on reload', async ({
  page,
  hub,
  gotoTill,
}) => {
  await gotoTill('/');
  await expect(page.getByRole('heading', { name: 'Pair this till' })).toBeVisible();

  await page.getByLabel('Pairing code').fill('wrong00000');
  await page.getByRole('button', { name: 'Pair till' }).click();
  await expect(page.getByRole('alert')).toHaveText('Code not recognised');

  await page.getByLabel('Pairing code').fill('abcde12345');
  await page.getByRole('button', { name: 'Pair till' }).click();
  await expect(page.getByRole('heading', { name: 'Device check' })).toBeVisible();
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.getByRole('heading', { name: 'Login' })).toBeVisible();

  await page.reload();
  await expect(page.getByRole('heading', { name: 'Device check' })).toBeVisible();
  expect(hub.contractErrors()).toEqual([]);
});

test('a reinstalled device restores its 40 events from the hub', async ({
  page,
  hub,
  gotoTill,
}) => {
  hub.seedEvents('till-1', sealedDay(40));
  await gotoTill('/');
  await page.getByLabel('Pairing code').fill('ABCDE-12345');
  await page.getByRole('button', { name: 'Pair till' }).click();
  await expect(page.getByRole('heading', { name: 'Device check' })).toBeVisible();
  const counts = await page.evaluate(
    () =>
      new Promise<{ journal: number; outbox: number }>((resolve, reject) => {
        const open = indexedDB.open('till');
        open.onerror = () => reject(new Error('open failed'));
        open.onsuccess = () => {
          const db = open.result;
          const tx = db.transaction(['journal', 'outbox']);
          const j = tx.objectStore('journal').count();
          const o = tx.objectStore('outbox').count();
          tx.oncomplete = () => resolve({ journal: j.result, outbox: o.result });
        };
      }),
  );
  expect(counts).toEqual({ journal: 40, outbox: 0 });
  expect(hub.contractErrors()).toEqual([]);
});

test('a journal behind the hub shows the blocking error', async ({ page, hub, gotoTill }) => {
  hub.seedEvents('till-1', sealedDay(40));
  await gotoTill('/');
  await expect(page.getByRole('heading', { name: 'Pair this till' })).toBeVisible();
  // plant a short local journal before pairing
  await page.evaluate(
    () =>
      new Promise<void>((resolve, reject) => {
        const open = indexedDB.open('till');
        open.onerror = () => reject(new Error('open failed'));
        open.onsuccess = () => {
          const tx = open.result.transaction('journal', 'readwrite');
          tx.objectStore('journal').put({
            seq: 1,
            eventId: 'x',
            type: 'shift.opened',
            businessDate: '2026-12-07',
          });
          tx.oncomplete = () => resolve();
        };
      }),
  );
  await page.getByLabel('Pairing code').fill('ABCDE-12345');
  await page.getByRole('button', { name: 'Pair till' }).click();
  await expect(
    page.getByText(/doesn't match the hub \(local 1, hub 40\) — call support/),
  ).toBeVisible();
});
