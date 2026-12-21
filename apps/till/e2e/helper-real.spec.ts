/**
 * Till <-> REAL print helper, hub down (print-helper plan Task 11).
 *
 *  - the till is served at a production-shaped https origin (https://h-e2e1.hub.pos.test) through Playwright
 *    routing (fixtures/productionOrigin.ts), so the real helper's origin gate sees the Origin it expects;
 *  - the helper is the real one (apps/print-helper, spawned from source) on the till's fixed port 9123;
 *  - the receipt printer is a printer simulator on this machine's private LAN address (the helper refuses
 *    loopback printers); the seeded master data points at it;
 *  - the hub is the e2e fake hub, taken down with setOffline.
 */
import { test as base, expect, type Page } from '@playwright/test';
import {
  tillSnapshot,
  printDocFor,
  renderBytes,
  type Invoice,
  type JournalEvent,
  type TillId,
} from '@pos-base/core';
import {
  decodeEscPos,
  startPrinterSim,
  type PrinterSim,
} from '@pos-base/escpos-transport/test-support';
import { startHelper, type RunningHelper } from '@pos-base/print-helper/test-support';
import { startFakeHub, type FakeHub } from './fixtures/fakeHub';
import { seedStore } from './fixtures/seed';
import { ringAdoboAndPay, signInAndOpenShift } from './fixtures/flows';
import {
  HUB_DOMAIN,
  HUB_ORIGIN,
  openTillAtProductionOrigin,
  routeProductionOrigin,
} from './fixtures/productionOrigin';
import { firstPrivateIPv4 } from './fixtures/privateNetwork';
import { denyLocalNetworkAccess } from './fixtures/localNetwork';

const HELPER_PORT = 9123;
const PRINTER_HOST = firstPrivateIPv4();
// The fake hub advertises minHelperVersion 1.0.0 by default; the real helper is older, so tell the hub
// to ask for exactly the version that is running (otherwise the till rightly reports `outdated`).
let helperVersion = '0.1.0';

interface Fixtures {
  /** Chromium's local-network-access permission for the till's origin (default granted). */
  localNetwork: 'granted' | 'denied';
  sim: PrinterSim;
  hub: FakeHub;
  gotoTill: (path?: string) => Promise<void>;
}

const test = base.extend<Fixtures>({
  localNetwork: ['granted', { option: true }],
  // Playwright requires an object pattern for fixture deps, even when there are none.
  // eslint-disable-next-line no-empty-pattern
  sim: async ({}, provide) => {
    const host = PRINTER_HOST;
    if (host === undefined) throw new Error('no private IPv4');
    const sim = await startPrinterSim({ host });
    await provide(sim);
    await sim.close();
  },
  hub: async ({ sim }, provide) => {
    const seed = seedStore();
    seed.printers = seed.printers.map((p) =>
      p.id === 'printer-1' ? { ...p, host: PRINTER_HOST ?? p.host, port: sim.port } : p,
    );
    const hub = await startFakeHub({ seed, minHelperVersion: helperVersion });
    await provide(hub);
    await hub.close();
  },
  gotoTill: async ({ browser, page, context, hub, localNetwork }, provide) => {
    await routeProductionOrigin(context, () => hub.origin);
    // Chromium gates https -> 127.0.0.1 requests behind its local-network-access permission.
    if (localNetwork === 'granted') await context.grantPermissions(['local-network-access']);
    await provide(async (path = '/') => {
      await openTillAtProductionOrigin(page, path);
      // Never granted + set to `denied` (what "Block" does): fetches fail and the till can tell why.
      if (localNetwork === 'denied') await denyLocalNetworkAccess(browser, page, HUB_ORIGIN);
    });
  },
});

// The till's service worker would answer before routing sees the request.
test.use({ serviceWorkers: 'block' });
test.skip(PRINTER_HOST === undefined, 'no private (RFC 1918) IPv4 address on this machine');

let helper: RunningHelper | null = null;
test.beforeAll(async () => {
  helper = await startHelper({ port: HELPER_PORT, hubDomain: HUB_DOMAIN });
  const hello = (await (await fetch(`${helper.url}/v1/hello`)).json()) as { version: string };
  helperVersion = hello.version;
});
test.afterAll(async () => {
  await helper?.stop();
  helper = null;
});

// ---- helpers --------------------------------------------------------------------------------

const textOf = (bytes: Uint8Array): string =>
  decodeEscPos(bytes)
    .filter((o) => o.op === 'text')
    .map((o) => o.value ?? '')
    .join('\n');
const hasDrawer = (bytes: Uint8Array): boolean =>
  decodeEscPos(bytes).some((o) => o.op === 'drawer');
const count = (haystack: string, needle: string): number => haystack.split(needle).length - 1;

/** Every event in the till's own IndexedDB journal, oldest first. */
async function journalOf(page: Page): Promise<JournalEvent[]> {
  return page.evaluate(
    () =>
      new Promise<JournalEvent[]>((resolve, reject) => {
        const open = indexedDB.open('till');
        open.onerror = (): void => reject(open.error);
        open.onsuccess = (): void => {
          const all = open.result.transaction('journal').objectStore('journal').getAll();
          all.onerror = (): void => reject(all.error);
          all.onsuccess = (): void => resolve(all.result as JournalEvent[]);
        };
      }),
  );
}

async function takeHubDown(page: Page, hub: FakeHub): Promise<void> {
  hub.setOffline(true);
  await expect(page.getByRole('status').filter({ hasText: 'Standalone' })).toBeVisible({
    timeout: 30_000,
  });
  await expect(
    page.getByRole('status').filter({ hasText: 'Printing via print helper' }),
  ).toBeVisible();
}

async function payExactCash(page: Page): Promise<void> {
  await page.getByRole('button', { name: /Exact cash/ }).click();
  await page.getByRole('button', { name: 'Complete sale' }).click();
}

async function supervisorApproves(page: Page): Promise<void> {
  const sup = page.getByRole('dialog', { name: 'Supervisor approval' });
  await sup.getByRole('button', { name: /Ben Santos/ }).click();
  for (const d of '1470') await sup.getByRole('button', { name: d, exact: true }).click();
}

// ---- scenarios ------------------------------------------------------------------------------

test.describe('till with the real print helper', () => {
  test('device check finds the helper (present) at the production-shaped origin', async ({
    page,
    gotoTill,
  }) => {
    await gotoTill('/');
    expect(new URL(page.url()).origin).toBe(HUB_ORIGIN);
    await page.getByLabel('Pairing code').fill('ABCDE-12345');
    await page.getByRole('button', { name: 'Pair till' }).click();
    await expect(page.getByRole('heading', { name: 'Device check' })).toBeVisible();
    await expect(page.getByText('OK — Hub reachable')).toBeVisible();
    await expect(page.getByText('OK — Print helper found')).toBeVisible();
  });

  test.describe('local network access denied', () => {
    test.use({ localNetwork: 'denied' });

    test('the device check reports it as blocked with the allow-it hint', async ({
      page,
      gotoTill,
    }) => {
      await gotoTill('/');
      await page.getByLabel('Pairing code').fill('ABCDE-12345');
      await page.getByRole('button', { name: 'Pair till' }).click();
      await expect(page.getByRole('heading', { name: 'Device check' })).toBeVisible();
      await expect(page.getByText('Problem — Local network access is blocked')).toBeVisible();
      await expect(page.getByText(/Allow local network access for printing/)).toBeVisible();
    });
  });

  test('hub down: a cash sale prints one SALES INVOICE with a drawer kick, byte-identical to core', async ({
    page,
    hub,
    sim,
    gotoTill,
  }) => {
    await signInAndOpenShift(page, gotoTill);
    await takeHubDown(page, hub);

    await ringAdoboAndPay(page);
    await payExactCash(page);
    await expect(page.getByTestId('change')).toBeVisible();

    await expect.poll(() => sim.jobs().length).toBe(1);
    const bytes = sim.jobs()[0] as Uint8Array;
    expect(textOf(bytes)).toContain('SALES INVOICE');
    expect(hasDrawer(bytes)).toBe(true);

    // the event the till journaled, rendered by core with the same master data
    const sale = (await journalOf(page)).find((e) => e.type === 'sale.completed');
    if (sale === undefined) throw new Error('no sale.completed in the till journal');
    const master = tillSnapshot(seedStore(), 'till-1' as TillId);
    const expected = renderBytes(
      printDocFor(
        sale,
        { master, invoiceById: (): Invoice | undefined => undefined },
        {
          reprint: false,
          kickDrawer: true,
        },
      ),
      { width: 48 },
    );
    expect(Buffer.from(bytes).equals(Buffer.from(expected))).toBe(true);
    expect(hub.prints()).toHaveLength(0); // it really went through the helper, not the hub
    // the kick was delivered, so exactly one drawer.opened was journaled (hub down: local journal only)
    await expect
      .poll(async () => (await journalOf(page)).filter((e) => e.type === 'drawer.opened').length)
      .toBe(1);
  });

  test('an SC/PWD sale prints the holder block', async ({ page, hub, sim, gotoTill }) => {
    await signInAndOpenShift(page, gotoTill);
    await takeHubDown(page, hub);

    await page.keyboard.type('open');
    await expect(page.getByRole('option', { name: /OPEN/ })).toBeVisible();
    await page.keyboard.press('Enter');
    for (const d of '1000')
      await page.getByRole('dialog').getByRole('button', { name: d, exact: true }).click();
    await page.getByRole('button', { name: 'Add item' }).click();
    await page.getByRole('radio', { name: 'TAKE OUT' }).click();
    await page.keyboard.press('F9');
    await expect(page.getByRole('heading', { name: 'Payment' })).toBeVisible();
    await page.getByRole('button', { name: 'SC/PWD', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Senior / PWD discount' });
    await dialog.getByLabel('ID no. holder 1').fill('SC-12345');
    await dialog.getByLabel('Name holder 1').fill('Juan dela Cruz');
    await expect(dialog.getByTestId('preview-due')).toHaveText('₱714.28');
    await dialog.getByRole('button', { name: 'Confirm' }).click();
    await expect(dialog).toBeHidden();
    await payExactCash(page);
    await expect(page.getByTestId('change')).toBeVisible();

    await expect.poll(() => sim.jobs().length).toBe(1);
    const text = textOf(sim.jobs()[0] as Uint8Array);
    expect(text).toContain('SALES INVOICE');
    expect(text).toContain('Juan dela Cruz');
    expect(text).toContain('SC-12345');
    expect(text).toContain('Signature:');
  });

  test('a printer that drops mid-job: "Did the invoice print?" -> No -> a REPRINT copy', async ({
    page,
    hub,
    sim,
    gotoTill,
  }) => {
    await signInAndOpenShift(page, gotoTill);
    await takeHubDown(page, hub);

    await sim.setMode('drop_mid_job');
    await ringAdoboAndPay(page);
    await payExactCash(page);

    const ask = page.getByRole('dialog', { name: /Did invoice .* print\?/ });
    await expect(ask).toBeVisible();
    await expect(ask).toContainText('0000000001');
    expect(sim.jobs()).toHaveLength(1); // the partial first copy
    await sim.setMode('ok');
    await ask.getByRole('button', { name: /^No/ }).click();

    await expect.poll(() => sim.jobs().length).toBe(2);
    const reprint = sim.jobs()[1] as Uint8Array;
    expect(textOf(reprint)).toContain('REPRINT');
    expect(textOf(reprint)).toContain('SALES INVOICE');
    expect(hasDrawer(reprint)).toBe(false);

    await expect
      .poll(async () => (await journalOf(page)).filter((e) => e.type === 'print.result').length)
      .toBe(2);
    const events = await journalOf(page);
    expect(events.filter((e) => e.type === 'document.reprinted')).toHaveLength(1);
    // answered "No": the REPRINT copy never kicks, so no drawer open is journaled
    expect(events.filter((e) => e.type === 'drawer.opened')).toHaveLength(0);
    const results = events.flatMap((e) => (e.type === 'print.result' ? [e.payload] : []));
    expect(results.map((r) => [r.via, r.status])).toEqual([
      ['helper', 'uncertain'],
      ['helper', 'printed'],
    ]);
  });

  test('a training sale prints the training banner twice and does not open the drawer', async ({
    page,
    hub,
    sim,
    gotoTill,
  }) => {
    await signInAndOpenShift(page, gotoTill);
    await page.getByRole('button', { name: 'Start training' }).click();
    await supervisorApproves(page);
    await expect(
      page.getByRole('status').filter({ hasText: 'TRAINING MODE — nothing here is a real sale' }),
    ).toBeVisible();
    await takeHubDown(page, hub);

    await page.getByRole('combobox').focus();
    await ringAdoboAndPay(page);
    await payExactCash(page);
    await expect(page.getByText('T-000001')).toBeVisible();

    await expect.poll(() => sim.jobs().length).toBe(1);
    const bytes = sim.jobs()[0] as Uint8Array;
    const text = textOf(bytes);
    expect(count(text, 'TRAINING - NOT A SALES INVOICE')).toBe(2);
    expect(text).toContain('T-000001');
    expect(hasDrawer(bytes)).toBe(false);
  });

  test('a page from another origin cannot print through the helper', async ({
    page,
    context,
    sim,
  }) => {
    await context.route('https://evil.test/**', (route) =>
      route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>evil</title>' }),
    );
    await context.grantPermissions(['local-network-access']);
    await page.goto('https://evil.test/');
    const result = await page.evaluate(async (port) => {
      try {
        const r = await fetch('http://127.0.0.1:9123/v1/print', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            jobId: '00000000-0000-4000-8000-000000000001',
            printer: { host: '192.168.1.1', port },
            bytesBase64: 'AA==',
          }),
        });
        return { outcome: 'response' as const, status: r.status };
      } catch (e) {
        return { outcome: 'blocked' as const, error: e instanceof Error ? e.name : String(e) };
      }
    }, sim.port);
    expect(result.outcome).toBe('blocked'); // CORS failure: no Access-Control-Allow-Origin on the 403
    expect(sim.jobs()).toHaveLength(0);
    // the helper itself answered 403 (observed from node with the same Origin)
    const direct = await fetch('http://127.0.0.1:9123/v1/print', {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: 'https://evil.test' },
      body: '{}',
    });
    expect(direct.status).toBe(403);
  });

  test('helper stopped: the next sale is queued and prints through the hub when it returns', async ({
    page,
    hub,
    sim,
    gotoTill,
  }) => {
    await signInAndOpenShift(page, gotoTill);
    await takeHubDown(page, hub);

    await helper?.stop();
    helper = null;
    try {
      await ringAdoboAndPay(page);
      await payExactCash(page);
      const queued = page.getByRole('dialog', { name: 'Not printed — queued' });
      await expect(queued).toBeVisible();
      await expect(queued).toContainText('not printed yet, queued');
      await queued.getByRole('button', { name: 'Done' }).click();
      expect(sim.jobs()).toHaveLength(0);
      expect(hub.prints()).toHaveLength(0);

      hub.setOffline(false);
      await expect.poll(() => hub.prints().length, { timeout: 60_000 }).toBe(1);
      const job = hub.prints()[0];
      expect(job?.kickDrawer).toBe(false); // a queued receipt never kicks the drawer late
      expect(job?.doc.some((b) => b.kind === 'drawer')).toBe(false);
      expect(JSON.stringify(job?.doc)).toContain('SALES INVOICE');
      // the fake hub only records the request (it has no printer behind it)
    } finally {
      helper = await startHelper({ port: HELPER_PORT, hubDomain: HUB_DOMAIN });
    }
  });
});
