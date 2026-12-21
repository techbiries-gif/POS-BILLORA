import { test, expect } from './fixtures/seed';
import { ringAdoboAndPay, signInAndOpenShift } from './fixtures/flows';
import { tillJournal, tillOutboxCount } from './fixtures/tillDb';

test.use({
  hubOptions: {
    pairingCodes: { 'ABCDE-12345': { tillId: 'till-1' }, 'FGHIJ-67890': { tillId: 'till-1' } },
  },
});

test('a revoked till blocks selling, keeps unsent sales, and re-pairs with a new code', async ({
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
    const queued = page.getByRole('dialog', { name: 'Not printed — queued' });
    await expect(queued).toBeVisible();
    await queued.getByRole('button', { name: 'Done' }).click();
    await page.getByRole('button', { name: 'New sale' }).click();
  };

  // Two sales while the hub is unreachable: they stay unsent.
  hub.setOffline(true);
  await expect(page.getByRole('status').filter({ hasText: 'Standalone' })).toBeVisible({
    timeout: 30_000,
  });
  await completeCashSale();
  await completeCashSale();
  await expect(page.getByRole('status').filter({ hasText: '2 waiting' })).toBeVisible();
  const before = await tillJournal(page);

  // The hub comes back but no longer recognises this till.
  hub.revokeTill('till-1');
  hub.setOffline(false);

  const heading = page.getByRole('heading', { name: 'This till needs to be paired again' });
  await expect(heading).toBeVisible({ timeout: 30_000 });
  await expect(
    page.getByText(
      /The store hub no longer recognises Till 1 \(it was removed or replaced in the back office\)\. 2 sales on this till have not reached the hub yet; they are kept safely and will send once the till is paired\./,
    ),
  ).toBeVisible();
  // Selling is unreachable.
  await expect(page.getByRole('combobox')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'New sale' })).toHaveCount(0);
  expect(hub.events().filter((e) => e.type === 'sale.completed')).toHaveLength(0);
  expect(await tillOutboxCount(page)).toBe(2);

  // A reload still shows the block.
  await page.reload();
  await expect(heading).toBeVisible({ timeout: 15_000 });
  expect(await tillOutboxCount(page)).toBe(2);

  // A wrong code is refused inline and keeps the block.
  await page.getByLabel('Pairing code').fill('wrong00000');
  await page.getByRole('button', { name: 'Pair till' }).click();
  await expect(page.getByRole('alert')).toHaveText('Code not recognised');
  await expect(heading).toBeVisible();

  // A new code for this till re-pairs; the unsent sales reach the hub unchanged.
  await page.getByLabel('Pairing code').fill('fghij67890');
  await page.getByRole('button', { name: 'Pair till' }).click();
  await expect(heading).toHaveCount(0, { timeout: 15_000 });
  await expect
    .poll(() => hub.events().filter((e) => e.type === 'sale.completed').length, { timeout: 20_000 })
    .toBe(2);
  await expect.poll(() => tillOutboxCount(page), { timeout: 15_000 }).toBe(0);

  const after = await tillJournal(page);
  expect(after).toEqual(before); // never rewritten
  const onHub = hub.events();
  const sales = after.filter((e) => e.type === 'sale.completed');
  for (const s of sales) {
    const h = onHub.find((e) => e.seq === s.seq);
    expect(h?.hash).toBe(s.hash);
  }
  const resume = hub.pairRequests().at(-1) as { resume?: { tillId: string; chain: unknown[] } };
  expect(resume.resume?.tillId).toBe('till-1');
  expect(hub.contractErrors()).toEqual([]);
});
