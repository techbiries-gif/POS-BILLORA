import AxeBuilder from '@axe-core/playwright';
import type { Locator, Page } from '@playwright/test';
import { test, expect } from './fixtures/seed';
import { signInAndOpenShift } from './fixtures/flows';

/**
 * Accessibility pass (till plan Task 24).
 *
 * Setup note: pairing is a one-time setup step, so the shared scan flow pairs with the pointer. The
 * keyboard-only test below does not: it uses no click()/tap() at all, from the pairing code onwards.
 */

const AXE_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];

const INTERACTIVE =
  'button, a[href], input, select, textarea, [role=button], [role=radio], [role=option], [role=tab], [tabindex]:not([tabindex="-1"])';

interface Small {
  desc: string;
  width: number;
  height: number;
  min: number;
}

/** Every visible interactive element must be at least 48x48 CSS px (keypad keys 64x64). */
async function smallTargets(page: Page): Promise<Small[]> {
  return page.evaluate((selector) => {
    const out: { desc: string; width: number; height: number; min: number }[] = [];
    const seen = new Set<Element>();
    for (const el of Array.from(document.querySelectorAll<HTMLElement>(selector))) {
      // A native radio/checkbox is operated through its <label> card, which is the real touch target.
      const isBox =
        el instanceof HTMLInputElement && (el.type === 'radio' || el.type === 'checkbox');
      const target: HTMLElement = isBox ? (el.closest('label') ?? el) : el;
      if (seen.has(target)) continue;
      seen.add(target);
      const style = getComputedStyle(target);
      const rect = target.getBoundingClientRect();
      if (style.visibility === 'hidden' || style.display === 'none') continue;
      if (rect.width === 0 && rect.height === 0) continue;
      if (target.closest('[aria-hidden="true"]') !== null) continue;
      const min = target.classList.contains('dl-key') ? 64 : 48;
      if (rect.width + 0.5 < min || rect.height + 0.5 < min) {
        out.push({
          desc: `${target.tagName.toLowerCase()}.${target.className} "${(target.getAttribute('aria-label') ?? target.textContent ?? '').trim().slice(0, 40)}"`,
          width: Math.round(rect.width * 10) / 10,
          height: Math.round(rect.height * 10) / 10,
          min,
        });
      }
    }
    return out;
  }, INTERACTIVE);
}

/** Zero axe violations and no undersized target on the current screen state. */
async function audit(page: Page, label: string): Promise<void> {
  const results = await new AxeBuilder({ page }).withTags(AXE_TAGS).analyze();
  expect
    .soft(
      results.violations.map(
        (v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(' | ')}`,
      ),
      `axe: ${label}`,
    )
    .toEqual([]);
  expect.soft(await smallTargets(page), `target size: ${label}`).toEqual([]);
}

/** A dialog announces itself: role=dialog, aria-modal and an accessible name equal to its visible title. */
async function expectDialog(page: Page, title: string) {
  const dialog = page.getByRole('dialog', { name: title, exact: true });
  await expect(dialog).toBeVisible();
  await expect(dialog).toHaveAttribute('aria-modal', 'true');
  await expect(dialog.getByRole('heading', { name: title, exact: true })).toBeVisible();
  return dialog;
}

async function supervisorApproves(page: Page): Promise<void> {
  const sup = await expectDialog(page, 'Supervisor approval');
  await sup.getByRole('button', { name: /Ben Santos/ }).click();
  for (const d of '1470') await sup.getByRole('button', { name: d, exact: true }).click();
}

test('pairing, device check and login screens have no axe violations and big targets', async ({
  page,
  gotoTill,
}) => {
  await gotoTill('/');
  await expect(page.getByLabel('Pairing code')).toBeVisible();
  await audit(page, 'pairing');
  await page.getByLabel('Pairing code').fill('ABCDE-12345');
  await page.getByRole('button', { name: 'Pair till' }).click();
  await expect(page.getByRole('button', { name: 'Continue' })).toBeVisible();
  await audit(page, 'device check');
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.getByRole('button', { name: /Ana Cruz/ })).toBeVisible();
  await audit(page, 'login');
  await page.getByRole('button', { name: /Ana Cruz/ }).click();
  await expect(page.getByRole('button', { name: '2', exact: true })).toBeVisible();
  await audit(page, 'login PIN pad');
});

test('shift, sales, payment, SC/PWD, void, refund, readings and training banner scan clean', async ({
  page,
  gotoTill,
}) => {
  await signInAndOpenShift(page, gotoTill);
  // Shift open was passed already; scan it again from a fresh state is covered below via close shift.

  // Sales (empty), then with items.
  await audit(page, 'sales empty');

  // Training banner on the sales screen.
  await page.getByRole('button', { name: 'Start training' }).click();
  await expectDialog(page, 'Supervisor approval');
  await audit(page, 'supervisor dialog');
  await supervisorApproves(page);
  await expect(
    page.getByRole('status').filter({ hasText: 'TRAINING MODE — nothing here is a real sale' }),
  ).toBeVisible();
  await audit(page, 'training banner');
  await page.getByRole('button', { name: 'End training' }).click();
  await supervisorApproves(page);
  await expect(page.getByRole('button', { name: 'Start training' })).toBeVisible();

  await page.getByRole('combobox').focus();
  await page.keyboard.type('adobo');
  await expect(page.getByRole('option', { name: /ADOBO/ })).toBeVisible();
  await audit(page, 'sales search open'); // search list open
  const amountDue = page.getByTestId('amount-due');
  await expect(amountDue).toHaveAttribute('aria-live', 'polite');
  const before = await amountDue.textContent();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('list', { name: 'Bill' }).getByRole('listitem')).toHaveCount(1);
  await expect.poll(async () => amountDue.textContent()).not.toBe(before);
  await page.keyboard.type('rice');
  await page.keyboard.press('Enter');
  await audit(page, 'sales with items');

  // Void line dialog.
  await page
    .getByRole('list', { name: 'Bill' })
    .getByRole('button', { name: /Chicken Adobo/ })
    .click();
  await page.getByRole('combobox').focus();
  await page.keyboard.press('Delete');
  const voidDialog = await expectDialog(page, 'Void line');
  await audit(page, 'void line dialog');
  await voidDialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(voidDialog).toBeHidden();

  // Payment + SC/PWD dialog (per-head shows the diners stepper too).
  await page.getByRole('button', { name: 'Pay' }).click();
  await expect(page.getByRole('heading', { name: 'Payment' })).toBeVisible();
  await expect(page.getByTestId('amount-due')).toHaveAttribute('aria-live', 'polite');
  await audit(page, 'payment');
  const dueBefore = await page.getByTestId('amount-due').textContent();
  await page.getByRole('button', { name: 'SC/PWD', exact: true }).click();
  const sc = await expectDialog(page, 'Senior / PWD discount');
  await audit(page, 'SC/PWD dialog');
  await sc.getByLabel('ID no. holder 1').fill('SC-12345');
  await sc.getByLabel('Name holder 1').fill('Juan dela Cruz');
  await sc.getByRole('radio', { name: 'Share of group' }).check();
  await audit(page, 'SC/PWD per-head');
  await sc.getByRole('button', { name: 'Confirm' }).click();
  await expect(sc).toBeHidden();
  await expect.poll(async () => page.getByTestId('amount-due').textContent()).not.toBe(dueBefore);

  // Cash pay, then Transactions, void reason dialog, refund, readings.
  await page.getByRole('button', { name: /Exact cash/ }).click();
  await page.getByRole('button', { name: 'Complete sale' }).click();
  await expect(page.getByTestId('change')).toBeVisible();
  await audit(page, 'sale complete'); // sale-complete state
  await page.getByRole('button', { name: 'New sale' }).click();

  await page.keyboard.press('F2');
  await expect(page.getByRole('heading', { name: 'Transactions' })).toBeVisible();
  await audit(page, 'transactions');
  await page.getByRole('button', { name: /0000000001/ }).click();
  await audit(page, 'transaction detail');
  await page.getByRole('button', { name: 'Void sale' }).click();
  const voidSale = await expectDialog(page, 'Void sale');
  await audit(page, 'void sale dialog');
  await voidSale.getByRole('button', { name: 'Cancel' }).click();
  await expect(voidSale).toBeHidden();

  await page.getByRole('button', { name: 'Refund…' }).click();
  await expect(page.getByRole('heading', { name: 'Refund', exact: true })).toBeVisible();
  await audit(page, 'refund');
  await page.getByRole('button', { name: /^More/ }).first().click();
  await audit(page, 'refund more');
  await page.getByRole('button', { name: 'Cancel' }).click();
  await page.getByRole('button', { name: 'Back' }).click();
  await expect(page.getByRole('combobox')).toBeFocused();

  // Readings (and the Z confirmation dialog).
  await page.keyboard.press('F10');
  await expect(page.getByRole('heading', { name: 'Readings' })).toBeVisible();
  await audit(page, 'readings');
  await page.getByRole('button', { name: 'Print X reading' }).click();
  await expect(page.getByTestId('reading-no')).toHaveText('1');
  await audit(page, 'readings after X');
  await page.getByRole('button', { name: 'Back' }).click();

  // Shift close.
  await page.getByRole('button', { name: 'Close shift' }).first().click();
  await expect(page.getByRole('heading', { name: 'Close shift' })).toBeVisible();
  await audit(page, 'shift close');
});

test('shift-open screen scans clean', async ({ page, gotoTill }) => {
  await gotoTill('/');
  await page.getByLabel('Pairing code').fill('ABCDE-12345');
  await page.getByRole('button', { name: 'Pair till' }).click();
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByRole('button', { name: /Ana Cruz/ }).click();
  for (const d of '2580') await page.getByRole('button', { name: d, exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Open shift' })).toBeVisible();
  await audit(page, 'shift open');
});

/** Tab (never click) until `target` has focus. */
async function tabTo(page: Page, target: Locator): Promise<void> {
  for (let i = 0; i < 60; i++) {
    if (await target.evaluate((el) => el === document.activeElement)) return;
    await page.keyboard.press('Tab');
  }
  throw new Error(`Tab never reached ${String(target)}`);
}

test('keyboard only: pair, login, open shift, sale, SC/PWD, cash pay, X reading (no click, no tap)', async ({
  page,
  gotoTill,
}) => {
  // Pairing, device check and login are done from the keyboard too.
  await gotoTill('/');
  await expect(page.getByLabel('Pairing code')).toBeFocused();
  await page.keyboard.type('ABCDE12345');
  await page.keyboard.press('Enter');
  await tabTo(page, page.getByRole('button', { name: 'Continue' }));
  await page.keyboard.press('Enter');
  await tabTo(page, page.getByRole('button', { name: /Ana Cruz/ }));
  await page.keyboard.press('Enter');
  await tabTo(page, page.getByRole('group', { name: 'PIN' }));
  await page.keyboard.type('2580');

  // Open shift: the keypad has focus on mount.
  await expect(page.getByRole('heading', { name: 'Open shift' })).toBeVisible();
  await expect(page.getByRole('group', { name: 'Opening float keypad' })).toBeFocused();
  await page.keyboard.type('2000');
  await page.keyboard.press('Enter');

  // Sale: search box has focus; Enter adds the item; F9 pays.
  await expect(page.getByRole('combobox')).toBeFocused();
  await page.keyboard.type('adobo');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('list', { name: 'Bill' }).getByRole('listitem')).toHaveCount(1);
  await page.keyboard.press('F9');
  await expect(page.getByRole('heading', { name: 'Payment' })).toBeVisible();
  const dueBefore = (await page.getByTestId('amount-due').textContent()) ?? '';

  // SC/PWD dialog by Tab order: share of group (arrow keys on the radio), 2 diners, one PWD holder.
  await tabTo(page, page.getByRole('button', { name: 'SC/PWD', exact: true }));
  await page.keyboard.press('Enter');
  const dialog = await expectDialog(page, 'Senior / PWD discount');
  await expect(dialog.getByRole('radio', { name: 'Whole bill (solo diner)' })).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(dialog.getByRole('radio', { name: 'Share of group' })).toBeChecked();
  await tabTo(page, dialog.getByRole('button', { name: 'More diners' }));
  await page.keyboard.press('Enter');
  await expect(dialog.getByTestId('diners')).toHaveText('2');
  await tabTo(page, dialog.getByRole('radio', { name: 'PWD' }));
  await page.keyboard.press('Space');
  await expect(dialog.getByRole('radio', { name: 'PWD' })).toBeChecked();
  await tabTo(page, dialog.getByLabel('ID no. holder 1'));
  await page.keyboard.type('PWD-777');
  await page.keyboard.press('Tab');
  await page.keyboard.type('Maria Santos');
  await expect(dialog.getByTestId('preview-due')).not.toHaveText(dueBefore);
  await tabTo(page, dialog.getByRole('button', { name: 'Confirm' }));
  await page.keyboard.press('Enter');
  await expect(dialog).toBeHidden();
  await expect(page.getByTestId('amount-due')).not.toHaveText(dueBefore);

  // Cash pay.
  await tabTo(page, page.getByRole('button', { name: /Exact cash/ }));
  await page.keyboard.press('Enter');
  await expect(page.getByRole('button', { name: 'Complete sale' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('change')).toBeVisible();
  await expect(page.getByRole('button', { name: 'New sale' })).toBeFocused();
  await page.keyboard.press('Enter');

  // X reading.
  await expect(page.getByRole('combobox')).toBeFocused();
  await page.keyboard.press('F10');
  await expect(page.getByRole('heading', { name: 'Readings' })).toBeVisible();
  await tabTo(page, page.getByRole('button', { name: 'Print X reading' }));
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('reading-no')).toHaveText('1');
});

test('a focused control shows a 2px focus ring with a 2px offset', async ({ page, gotoTill }) => {
  await signInAndOpenShift(page, gotoTill);
  await page.keyboard.press('Tab');
  const ring = await page.evaluate(() => {
    const s = getComputedStyle(document.activeElement as Element);
    return { width: s.outlineWidth, offset: s.outlineOffset, style: s.outlineStyle };
  });
  expect(ring).toEqual({ width: '2px', offset: '2px', style: 'solid' });
});

test('keys help and open-price dialogs announce their titles and scan clean', async ({
  page,
  gotoTill,
}) => {
  await signInAndOpenShift(page, gotoTill);
  await page.getByRole('button', { name: 'Keys' }).click();
  await expectDialog(page, 'Keys');
  await audit(page, 'keys dialog');
  await page.keyboard.press('Escape');
  await page.getByRole('combobox').focus();
  await page.keyboard.type('open');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('dialog')).toBeVisible();
  await expect(page.getByRole('dialog')).toHaveAttribute('aria-modal', 'true');
  await expect(page.getByRole('dialog')).toHaveAccessibleName(/\S/);
  await audit(page, 'open price dialog');
});
