import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';

// An unpaired till (no hub behind vite preview) shows the pairing screen; the kit checks run against it.

test('loads and has no axe violations', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Pair this till' })).toBeVisible();
  const results = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag22aa'])
    .analyze();
  expect(results.violations).toEqual([]);
});

test('touch targets meet the sizes in real layout', async ({ page }) => {
  await page.goto('/');
  const pairBtn = await page.getByRole('button', { name: 'Pair till' }).boundingBox();
  expect(pairBtn?.height).toBeGreaterThanOrEqual(64);
  const code = await page.getByLabel('Pairing code').boundingBox();
  expect(code?.height).toBeGreaterThanOrEqual(48);
});

test('daylight tokens and fonts are applied', async ({ page }) => {
  await page.goto('/');
  const accent = await page.evaluate(() =>
    getComputedStyle(document.documentElement).getPropertyValue('--dl-accent').trim(),
  );
  expect(accent).toBe('#11705a');
  const bg = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
  expect(bg).toBe('rgb(251, 250, 247)');
});
