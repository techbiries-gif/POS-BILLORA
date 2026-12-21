import { test, expect } from './fixtures/seed';
import type { Page } from '@playwright/test';

async function reachLogin(page: Page, gotoTill: (p?: string) => Promise<void>): Promise<void> {
  await gotoTill('/');
  await page.getByLabel('Pairing code').fill('abcde12345');
  await page.getByRole('button', { name: 'Pair till' }).click();
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.getByRole('heading', { name: 'Login' })).toBeVisible();
}

test('pick a name, type the PIN on the physical keyboard, Enter -> open shift', async ({
  page,
  gotoTill,
}) => {
  await reachLogin(page, gotoTill);
  await page.getByRole('button', { name: /Ana Cruz/ }).click();
  await page.keyboard.type('2580');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { name: 'Open shift' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Log out' })).toBeVisible();
  await page.getByRole('button', { name: 'Log out' }).click();
  await expect(page.getByRole('heading', { name: 'Login' })).toBeVisible();
});

test('a wrong PIN shows the tries left', async ({ page, gotoTill }) => {
  await reachLogin(page, gotoTill);
  await page.getByRole('button', { name: /Ana Cruz/ }).click();
  await page.keyboard.type('1111');
  await expect(page.getByRole('alert')).toHaveText('Wrong PIN — 4 tries left');
  await expect(page.getByRole('heading', { name: 'Open shift' })).toHaveCount(0);
});
