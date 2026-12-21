/**
 * Integration Task 4b: a whole business day through the real parts.
 *
 * Real: the till (Chromium, built till served by the hub), the hub (a separate OS process with its own
 * SQLite), the print helper (port 9123). Simulated: the cloud (FakeCloud over HTTP) and the receipt
 * printer (printer simulator). The till is opened at a production-shaped origin (see
 * fixtures/productionOrigin.ts) because the real helper only accepts that origin shape.
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test, expect, type Page } from '@playwright/test';
import {
  computeZReading,
  printDocFor,
  renderBytes,
  tillSnapshot,
  verifyChain,
  type Invoice,
  type JournalEvent,
  type TillId,
  type ZReading,
} from '@pos-base/core';
import {
  decodeEscPos,
  startPrinterSim,
  type PrinterSim,
} from '@pos-base/escpos-transport/test-support';
import { startHelper, type RunningHelper } from '@pos-base/print-helper/test-support';
import {
  startFakeCloudServer,
  type FakeCloudServer,
} from '@pos-base/hub/test-support/fake-cloud-server';
import { startSystemHub, type SystemHub } from '@pos-base/hub/test-support/system-hub';
import { systemMaster } from '@pos-base/hub/test-support/system-master';
import { readHubJournal } from '@pos-base/hub/test-support/journal-reader';
import {
  HUB_DOMAIN,
  openTillAtProductionOrigin,
  routeProductionOrigin,
} from './fixtures/productionOrigin';
import { firstPrivateIPv4 } from './fixtures/privateNetwork';
import { tillJournal, tillOutboxCount, tillToken } from './fixtures/tillDb';

const HELPER_PORT = 9123;
const PRINTER_HOST = firstPrivateIPv4();
const TILL_DIST = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'dist');

test.use({ serviceWorkers: 'block' });
test.skip(PRINTER_HOST === undefined, 'no private (RFC 1918) IPv4 address on this machine');

let dataRoot = '';
let sim: PrinterSim | null = null;
let cloud: FakeCloudServer | null = null;
let hub: SystemHub | null = null;
let helper: RunningHelper | null = null;

test.afterAll(async () => {
  await hub?.kill().catch(() => undefined);
  await helper?.stop().catch(() => undefined);
  await cloud?.stop().catch(() => undefined);
  await sim?.close().catch(() => undefined);
  if (dataRoot !== '') fs.rmSync(dataRoot, { recursive: true, force: true });
});

// ---- helpers --------------------------------------------------------------------------------

const textOf = (bytes: Uint8Array): string =>
  decodeEscPos(bytes)
    .filter((o) => o.op === 'text')
    .map((o) => o.value ?? '')
    .join('\n');
const hasDrawer = (bytes: Uint8Array): boolean =>
  decodeEscPos(bytes).some((o) => o.op === 'drawer');

const keypad = async (page: Page, digits: string): Promise<void> => {
  for (const d of digits) await page.getByRole('button', { name: d, exact: true }).click();
};

async function supervisorApproves(page: Page): Promise<void> {
  const sup = page.getByRole('dialog', { name: 'Supervisor approval' });
  await sup.getByRole('button', { name: /Ben Santos/ }).click();
  for (const d of '1470') await sup.getByRole('button', { name: d, exact: true }).click();
}

/** Type a search ("2*adobo") and add the highlighted result. */
async function ring(page: Page, query: string, name: RegExp): Promise<void> {
  await page.getByRole('combobox').focus();
  await page.keyboard.type(query);
  await expect(page.getByRole('option', { name })).toBeVisible();
  await page.keyboard.press('Enter');
}

const billLines = (page: Page) => page.getByRole('list', { name: 'Bill' }).getByRole('listitem');

async function setCategory(page: Page, name: 'DINE IN' | 'TAKE OUT'): Promise<void> {
  await page.getByRole('radio', { name }).click();
}

async function goToPay(page: Page): Promise<void> {
  await page.getByRole('combobox').focus();
  await page.keyboard.press('F9');
  await expect(page.getByRole('heading', { name: 'Payment' })).toBeVisible();
}

async function payCash(page: Page): Promise<void> {
  await page.getByRole('button', { name: /Exact cash/ }).click();
  await page.getByRole('button', { name: 'Complete sale' }).click();
  await expect(page.getByTestId('change')).toBeVisible();
}

async function newSale(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'New sale' }).click();
  await expect(page.getByRole('combobox')).toBeFocused();
}

async function scWholeBill(page: Page, id: string, name: string): Promise<void> {
  await page.getByRole('button', { name: 'SC/PWD', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Senior / PWD discount' });
  await dialog.getByLabel('ID no. holder 1').fill(id);
  await dialog.getByLabel('Name holder 1').fill(name);
  await expect(dialog.getByTestId('preview-due')).toHaveText('₱714.28');
  await dialog.getByRole('button', { name: 'Confirm' }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByTestId('amount-due')).toHaveText('₱714.28');
}

async function openTransactions(page: Page): Promise<void> {
  await page.getByRole('combobox').focus();
  await page.keyboard.press('F2');
  await expect(page.getByRole('heading', { name: 'Transactions' })).toBeVisible();
}

const until = async (what: string, ok: () => boolean | Promise<boolean>, ms = 30_000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await ok()) return;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(
    `timed out waiting for ${what}\n--- hub log tail ---\n${hub?.logs().slice(-2000)}`,
  );
};

// ---- the day --------------------------------------------------------------------------------

test('a business day through the real till, hub and print helper', async ({ page, context }) => {
  test.setTimeout(6 * 60_000);
  const printerHost = PRINTER_HOST as string;
  dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'system-day-'));
  const printer = (sim = await startPrinterSim({ host: printerHost }));
  const master = systemMaster({ printerHost, printerPort: printer.port });
  cloud = await startFakeCloudServer({ master: master.master });
  const dataDir = path.join(dataRoot, 'hub-data');
  const theHub = (hub = await startSystemHub({
    dataDir,
    tillDistDir: TILL_DIST,
    cloudUrl: cloud.url,
  }));
  const theCloud = cloud;
  helper = await startHelper({ port: HELPER_PORT, hubDomain: HUB_DOMAIN });
  const jobsOf = (): Uint8Array[] => printer.jobs();
  const docs = (): string[] => jobsOf().map(textOf);
  const waitForJobs = (n: number) =>
    expect.poll(() => jobsOf().length, { timeout: 30_000 }).toBe(n);

  await routeProductionOrigin(context, () => theHub.url);
  await context.grantPermissions(['local-network-access']);

  // The hub answers 503 to /v1/pair until its first master pull has landed.
  await until('hub master pulled', async () => {
    const r = await fetch(`${theHub.url}/v1/pair`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ pairingCode: 'ZZZZ-ZZZZ', deviceLabel: 'probe' }),
    });
    return r.status !== 503;
  });

  // ---- 1. pair, device check ----
  await openTillAtProductionOrigin(page, '/');
  await page.getByLabel('Pairing code').fill(master.pairingCode);
  await page.getByRole('button', { name: 'Pair till' }).click();
  await expect(page.getByRole('heading', { name: 'Device check' })).toBeVisible();
  await expect(page.getByText('OK — Hub reachable')).toBeVisible();
  await expect(page.getByText('OK — Print helper found')).toBeVisible();
  await page.getByRole('button', { name: 'Continue' }).click();

  // ---- 2. cashier login, open shift ----
  await page.getByRole('button', { name: /Ana Cruz/ }).click();
  await keypad(page, master.cashier.pin);
  await expect(page.getByRole('heading', { name: 'Open shift' })).toBeVisible();
  await keypad(page, '2000');
  await page.getByRole('button', { name: 'Open shift' }).click();
  await expect(page.getByRole('combobox')).toBeFocused();
  await expect(page.getByRole('status').filter({ hasText: 'Hub connected' })).toBeVisible();

  // ---- 3. sale 1: TAKE OUT ADOBO x2 + RICE x1, cash ----
  await setCategory(page, 'TAKE OUT');
  await ring(page, '2*adobo', /ADOBO/);
  await expect(billLines(page)).toHaveCount(1);
  await ring(page, 'rice', /RICE/);
  await expect(billLines(page)).toHaveCount(2);
  await expect(page.getByTestId('amount-due')).toHaveText('₱530.00');
  await goToPay(page);
  await payCash(page);
  await waitForJobs(1);
  await newSale(page);

  // ---- 4. sale 2: SC whole bill, FEAST under TAKE OUT, one senior ----
  await setCategory(page, 'TAKE OUT');
  await ring(page, 'feast', /FEAST/);
  await expect(billLines(page)).toHaveCount(1);
  await goToPay(page);
  await expect(page.getByTestId('amount-due')).toHaveText('₱1,000.00');
  await scWholeBill(page, 'SC-12345', 'Juan dela Cruz');
  await payCash(page);
  await waitForJobs(2);
  await newSale(page);

  // ---- 5. sale 3: DINE IN with 10 % service charge, 2 diners, card ----
  await setCategory(page, 'DINE IN');
  await page.getByRole('button', { name: 'More diners' }).click();
  await ring(page, '2*adobo', /ADOBO/);
  await ring(page, '2*rice', /RICE/);
  await expect(billLines(page)).toHaveCount(2);
  await expect(page.getByTestId('amount-due')).toHaveText('₱659.99');
  await goToPay(page);
  await page.getByRole('button', { name: 'Card' }).click();
  await page.getByLabel('Reference').fill('APPR-778812');
  await page.getByRole('button', { name: 'Add payment' }).click();
  await expect(page.getByTestId('remaining')).toHaveText('₱0.00');
  await page.getByRole('button', { name: 'Complete sale' }).click();
  await expect(page.getByTestId('change')).toBeVisible();
  await waitForJobs(3);
  await newSale(page);

  // ---- 6. line void during a sale: ring BEER, void it, finish with RICE ----
  await setCategory(page, 'DINE IN');
  await ring(page, 'beer', /BEER/);
  await expect(billLines(page)).toHaveCount(1);
  await page.getByRole('button', { name: 'Void line' }).click();
  const lineVoid = page.getByRole('dialog', { name: 'Void line' });
  await lineVoid.getByRole('radio', { name: 'Wrong item' }).check();
  await lineVoid.getByRole('button', { name: 'Confirm void' }).click();
  await expect(lineVoid).toBeHidden();
  await expect(billLines(page).filter({ hasText: 'VOID' })).toHaveCount(1);
  await ring(page, 'rice', /RICE/);
  await expect(page.getByTestId('amount-due')).toHaveText('₱54.99');
  await goToPay(page);
  await payCash(page);
  await waitForJobs(4);
  await newSale(page);

  // ---- 7. void that paid sale (invoice 4) with supervisor PIN ----
  await openTransactions(page);
  await page.getByRole('button', { name: /0000000004/ }).click();
  await page.getByRole('button', { name: 'Void sale' }).click();
  const voidDlg = page.getByRole('dialog', { name: 'Void sale' });
  await voidDlg.getByRole('radio', { name: 'Customer changed order' }).check();
  await voidDlg.getByRole('button', { name: 'Confirm void' }).click();
  await supervisorApproves(page);
  await expect(page.getByRole('status').filter({ hasText: 'void slip' })).toBeVisible();
  await waitForJobs(5);

  // ---- 8. refund one ADOBO of invoice 1, found through the hub ----
  await page.getByLabel('Till', { exact: true }).fill('till-1');
  await page.getByLabel('Invoice no.').fill('0000000001');
  await page.getByRole('button', { name: 'Find', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Invoice 0000000001' })).toBeVisible();
  await page.getByRole('button', { name: 'Refund…' }).click();
  await expect(page.getByRole('heading', { name: 'Refund', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'More Chicken Adobo' }).click();
  await page.getByRole('radio', { name: 'Damaged' }).check();
  await page.getByRole('radio', { name: 'Cash', exact: true }).check();
  await page.getByRole('button', { name: /^Refund ₱/ }).click();
  await supervisorApproves(page);
  await expect(page.getByRole('heading', { name: 'Refund recorded' })).toBeVisible();
  await expect(page.getByTestId('receipt-preview')).toContainText('REFUND SLIP');
  await page.getByRole('button', { name: 'Done' }).click();
  await waitForJobs(6);
  await page.getByRole('button', { name: 'Back' }).click();
  await expect(page.getByRole('combobox')).toBeFocused();

  // ---- 9. X reading ----
  await page.keyboard.press('F10');
  await expect(page.getByRole('heading', { name: 'Readings' })).toBeVisible();
  await page.getByRole('button', { name: 'Print X reading' }).click();
  await expect(page.getByTestId('x-result')).toBeVisible();
  await waitForJobs(7);
  await page.getByRole('button', { name: 'Back' }).click();
  await expect(page.getByRole('combobox')).toBeFocused();

  // ---- 10. SIGKILL the hub, keep selling standalone through the real helper ----
  await theHub.kill();
  await expect(page.getByRole('status').filter({ hasText: 'Standalone' })).toBeVisible({
    timeout: 45_000,
  });
  await expect(
    page.getByRole('status').filter({ hasText: 'Printing via print helper' }),
  ).toBeVisible();

  await setCategory(page, 'TAKE OUT');
  await ring(page, 'adobo', /ADOBO/);
  await expect(page.getByTestId('amount-due')).toHaveText('₱240.00');
  await goToPay(page);
  await payCash(page);
  await waitForJobs(8);
  await newSale(page);

  await setCategory(page, 'TAKE OUT');
  await ring(page, 'feast', /FEAST/);
  await goToPay(page);
  await scWholeBill(page, 'PWD-778899', 'Maria Lopez');
  await payCash(page);
  await waitForJobs(9);
  await newSale(page);

  // ---- 11. hub back (same port, same data), the outbox drains, the merge is exact ----
  await theHub.restart();
  await expect(page.getByRole('status').filter({ hasText: 'Hub connected' })).toBeVisible({
    timeout: 60_000,
  });
  await until('outbox drained', async () => (await tillOutboxCount(page)) === 0, 60_000);
  const tillAfterMerge = await tillJournal(page);
  await until(
    'hub journal caught up',
    () => readHubJournal(dataDir, 'till-1').length === tillAfterMerge.length,
    30_000,
  );
  const token = await tillToken(page);
  const cursorRes = await fetch(`${theHub.url}/v1/tills/me/cursor`, {
    headers: { authorization: `Bearer ${token}` },
  });
  expect(cursorRes.status).toBe(200);
  const cursor = (await cursorRes.json()) as { hubContiguousSeq: number; missing: number[] };
  expect(cursor.hubContiguousSeq).toBe(tillAfterMerge[tillAfterMerge.length - 1]?.seq);
  expect(cursor.missing).toEqual([]);

  // ---- 12. close the shift, then the Z reading ----
  await page.getByRole('button', { name: 'Close shift' }).first().click();
  await keypad(page, '2000');
  await page.getByRole('button', { name: 'Close shift' }).last().click();
  await expect(page.getByTestId('variance')).toBeVisible();
  // expected cash 2,000.00 + cash sales 2,253.55 - cash back for the void and the refund 294.99
  await expect(page.getByTestId('variance')).toContainText('Short');
  await expect(page.getByTestId('variance')).toContainText('₱1,958.56');
  await waitForJobs(10);
  await page.getByRole('button', { name: 'Done' }).click();
  await page.getByRole('button', { name: 'Readings' }).click();
  await expect(page.getByRole('heading', { name: 'Readings' })).toBeVisible();
  await page.getByRole('button', { name: 'Run Z reading' }).click();
  await page
    .getByRole('dialog', { name: 'Run the Z reading?' })
    .getByRole('button', { name: 'Close business day' })
    .click();
  await supervisorApproves(page);
  await expect(page.getByTestId('z-counter')).toHaveText('1');
  await expect(page.getByTestId('reset-counter')).toHaveText('0');
  await waitForJobs(11);

  // =============================== assertions ===============================================
  const tillEvents = await tillJournal(page);
  const hubEvents = readHubJournal(dataDir, 'till-1');
  const businessDate = (tillEvents.find((e) => e.type === 'reading.z') as JournalEvent)
    .businessDate;
  const tillSnap = tillSnapshot(master.master, 'till-1' as TillId);

  // ---- the till's own events: numbers worked out by hand ----
  const sales = tillEvents.flatMap((e) => (e.type === 'sale.completed' ? [e] : []));
  expect(sales.map((e) => e.payload.invoice.documentNo)).toEqual([
    '0000000001',
    '0000000002',
    '0000000003',
    '0000000004',
    '0000000005',
    '0000000006',
  ]);
  const due = sales.map((e) => Number(e.payload.invoice.totals.totalDue));
  expect(due).toEqual([53000, 71428, 65999, 5499, 24000, 71428]);
  // service charge on the DINE IN sale: 10 % of the VAT-exclusive 600.00 = 53.57, VAT on it 6.42
  const dineIn = sales[2]?.payload.invoice.totals;
  expect([Number(dineIn?.serviceCharge), Number(dineIn?.serviceChargeVat)]).toEqual([5357, 642]);
  expect(textOf(jobsOf()[2] as Uint8Array)).toContain('Service Charge 10%');
  // senior: 1,000.00 / 1.12 = 892.86 -> VAT removed 107.15, 20 % of the exempt base = 178.57
  const sc = sales[1]?.payload.invoice.totals;
  expect([Number(sc?.scDiscount), Number(sc?.scPwdVatRemoved), Number(sc?.totalDue)]).toEqual([
    17857, 10715, 71428,
  ]);

  // ---- the printer: the exact ordered list of documents ----
  const kindOf = (t: string): string => {
    const no = (re: RegExp): string => re.exec(t)?.[1] ?? '?';
    if (t.includes('SALES INVOICE')) return `invoice ${no(/SI No\. (\d+)/)}`;
    if (t.includes('VOID SLIP')) return `void ${no(/Void Slip No\. (\d+)/)}`;
    if (t.includes('REFUND SLIP')) return `refund ${no(/Refund Slip No\. (\d+)/)}`;
    if (t.includes('X READING')) return `X ${no(/X Reading No\. (\d+)/)}`;
    if (t.includes('Z READING')) return `Z ${no(/Z Counter (\d+)/)}`;
    return 'unknown';
  };
  const printed = docs().map(kindOf);
  expect(printed).toEqual([
    'invoice 0000000001',
    'invoice 0000000002',
    'invoice 0000000003',
    'invoice 0000000004',
    'void 0000000001',
    'refund 0000000001',
    'X 1',
    'invoice 0000000005', // standalone, through the print helper
    'invoice 0000000006', // standalone, through the print helper
    'X 2', // the reading the shift close prints
    'Z 1',
  ]);
  expect(new Set(printed).size).toBe(printed.length); // nothing printed twice
  expect(docs().some((t) => t.includes('REPRINT'))).toBe(false);

  // each job is byte-identical to core's rendering of the journaled event; drawer only for cash
  const invoiceById = (id: string): Invoice | undefined =>
    sales.find((e) => e.payload.invoice.id === id)?.payload.invoice;
  const ctx = { master: tillSnap, invoiceById };
  const cashIn = (payments: ReadonlyArray<{ kind: string }>): boolean =>
    payments.some((p) => p.kind === 'cash');
  const source = (kind: string): JournalEvent => {
    const [what, no] = kind.split(' ') as [string, string];
    const found = tillEvents.find((e) => {
      if (what === 'invoice')
        return e.type === 'sale.completed' && e.payload.invoice.documentNo === no;
      if (what === 'void') return e.type === 'invoice.voided' && e.payload.slipDocumentNo === no;
      if (what === 'refund') return e.type === 'refund.issued' && e.payload.slipDocumentNo === no;
      if (what === 'X') return e.type === 'reading.x' && e.payload.reading.readingNo === Number(no);
      return e.type === 'reading.z' && e.payload.reading.zCounter === Number(no);
    });
    if (found === undefined) throw new Error(`no journal event for printed document ${kind}`);
    return found;
  };
  const kicks: boolean[] = [];
  for (const [i, kind] of printed.entries()) {
    const ev = source(kind);
    const kick =
      ev.type === 'sale.completed'
        ? cashIn(ev.payload.invoice.payments)
        : ev.type === 'invoice.voided' || ev.type === 'refund.issued'
          ? cashIn(ev.payload.payments)
          : false;
    kicks.push(kick);
    const bytes = jobsOf()[i] as Uint8Array;
    const expected = renderBytes(printDocFor(ev, ctx, { reprint: false, kickDrawer: kick }), {
      width: 48,
    });
    expect(Buffer.from(bytes).equals(Buffer.from(expected)), `job ${i + 1} (${kind}) bytes`).toBe(
      true,
    );
    expect(hasDrawer(bytes), `job ${i + 1} (${kind}) drawer`).toBe(kick);
  }
  // cash invoices, the cash void and the cash refund kick; card invoice, X and Z readings do not
  expect(kicks).toEqual([true, true, false, true, true, true, false, true, true, false, false]);

  // ---- which path printed what: print.result via hub / helper ----
  const results = tillEvents.flatMap((e) => (e.type === 'print.result' ? [e.payload] : []));
  expect(results.every((r) => r.status === 'printed')).toBe(true);
  const viaHelper = results.filter((r) => r.via === 'helper').map((r) => r.sourceEventId);
  expect(viaHelper.sort()).toEqual([sales[4]?.eventId, sales[5]?.eventId].sort());
  expect(results.filter((r) => r.via === 'hub')).toHaveLength(9);

  // ---- every delivered drawer kick is journaled: 5 cash invoices + the cash void + the cash refund ----
  const opens = tillEvents.flatMap((e) => (e.type === 'drawer.opened' ? [e.payload.reason] : []));
  expect(opens).toHaveLength(kicks.filter(Boolean).length);
  expect(opens.filter((r) => r === 'sale')).toHaveLength(5); // incl. the two printed standalone
  expect(opens.filter((r) => r === 'void')).toHaveLength(1);
  expect(opens.filter((r) => r === 'refund')).toHaveLength(1);
  expect(opens).toHaveLength(7);

  // ---- the hub journal is the till journal, exactly once, in a valid chain ----
  const seqs = tillEvents.map((e) => e.seq);
  expect(seqs).toEqual(tillEvents.map((_, i) => i + 1));
  expect(new Set(tillEvents.map((e) => e.eventId)).size).toBe(tillEvents.length);
  expect(verifyChain(tillEvents)).toEqual({ ok: true });
  expect(hubEvents.map((e) => [e.seq, e.eventId, e.hash])).toEqual(
    tillEvents.map((e) => [e.seq, e.eventId, e.hash]),
  );
  expect(verifyChain(hubEvents)).toEqual({ ok: true });
  const finalCursor = (await (
    await fetch(`${theHub.url}/v1/tills/me/cursor`, {
      headers: { authorization: `Bearer ${token}` },
    })
  ).json()) as { hubContiguousSeq: number; missing: number[] };
  expect(finalCursor.hubContiguousSeq).toBe(tillEvents.length);
  expect(finalCursor.missing).toEqual([]);

  // ---- the FakeCloud got every event once, chain valid ----
  await until(
    'cloud has every event',
    () => theCloud.cloud.events().length >= tillEvents.length,
    60_000,
  );
  await new Promise((r) => setTimeout(r, 1_000)); // catch late duplicates
  const cloudEvents = [...theCloud.cloud.events()].sort((a, b) => a.seq - b.seq);
  expect(cloudEvents.map((e) => [e.seq, e.eventId, e.hash])).toEqual(
    tillEvents.map((e) => [e.seq, e.eventId, e.hash]),
  );
  expect(verifyChain(cloudEvents)).toEqual({ ok: true });

  // ---- the Z reading: stored = core recomputation over the hub journal = hand arithmetic ----
  const zIndex = hubEvents.findIndex((e) => e.type === 'reading.z');
  const zEvent = hubEvents[zIndex];
  if (zEvent === undefined || zEvent.type !== 'reading.z')
    throw new Error('no reading.z at the hub');
  const stored: ZReading = zEvent.payload.reading;
  const recomputed = computeZReading(hubEvents.slice(0, zIndex), {
    businessDate: stored.businessDate,
    to: stored.to,
  });
  expect(recomputed).toEqual(stored);
  const t = stored.totals;
  // hand arithmetic (centavos): gross 530+1000+600+50+240+1000 = 3,420.00
  expect(Number(t.grossSales)).toBe(342000);
  expect(Number(t.scDiscount)).toBe(2 * 17857);
  expect(Number(t.scPwdVatRemoved)).toBe(2 * 10715);
  expect(Number(t.pwdDiscount)).toBe(0);
  expect(Number(t.serviceCharge)).toBe(5357 + 446);
  expect(Number(t.serviceChargeVat)).toBe(642 + 53);
  expect(Number(t.voidAmount)).toBe(5499);
  expect(Number(t.refundAmount)).toBe(24000);
  expect(Number(t.netSales)).toBe(342000 - 21430 - 35714 - 5499 - 24000 + 5803 + 695);
  expect(Number(t.netSales)).toBe(261855);
  expect(Number(t.vatExemptSales)).toBe(2 * 89285);
  // VATable sales + VAT are the four non-senior invoices (530+600+50+240), NET of the voided
  // invoice (50.00 RICE + service charge: vatable 44.64 + VAT 5.36 = 50.00) and of the refund
  // (ADOBO 240.00 take-out, no service charge: 240.00): 1,420.00 - 50.00 - 240.00 = 1,130.00.
  expect(Number(t.vatableSales) + Number(t.vatAmount)).toBe(113000);
  const voidEv = hubEvents.find((e) => e.type === 'invoice.voided');
  const refundEv = hubEvents.find((e) => e.type === 'refund.issued');
  if (voidEv?.type !== 'invoice.voided' || refundEv?.type !== 'refund.issued')
    throw new Error('no void or refund at the hub');
  expect(Number(t.vatAmount)).toBe(
    sales.reduce((a, e) => a + Number(e.payload.invoice.totals.vatAmount), 0) -
      Number(voidEv.payload.reversed.vatAmount) -
      Number(refundEv.payload.refunded.vatAmount),
  );
  expect(t.counts).toMatchObject({
    invoices: 6,
    voidedInvoices: 1,
    lineVoids: 1,
    refunds: 1,
    scTxns: 2,
    pwdTxns: 0,
    drawerOpens: 7, // one per kick that reached the printer (the card invoice, X and Z do not kick)
  });
  expect(stored.zCounter).toBe(1);
  expect(stored.gtResetCounter).toBe(0);
  expect(Number(stored.oldGrandTotal)).toBe(0);
  expect(Number(stored.newGrandTotal)).toBe(342000); // old grand total + gross sales

  // ---- the hub's own recomputation and the electronic journal ----
  const supHeader = { 'x-supervisor': `${master.supervisor.id}:${master.supervisor.pin}` };
  const rd = await fetch(
    `${theHub.url}/v1/reports/reading?tillId=till-1&businessDate=${businessDate}&kind=z`,
    { headers: supHeader },
  );
  expect(rd.status).toBe(200);
  const hubZ = (await rd.json()) as { kind: 'z'; reading: ZReading; matches: boolean };
  expect(hubZ.matches).toBe(true);
  expect(hubZ.reading).toEqual(stored);
  const ej = await fetch(
    `${theHub.url}/v1/reports/ej?tillId=till-1&from=${businessDate}&to=${businessDate}`,
    { headers: supHeader },
  );
  expect(ej.status).toBe(200);
  expect(await ej.text()).toContain('CHAIN OK');

  console.log(
    'SUMMARY',
    JSON.stringify({
      due,
      serviceCharge: [Number(dineIn?.serviceCharge), Number(dineIn?.serviceChargeVat)],
      zTotals: {
        gross: Number(t.grossSales),
        vat: Number(t.vatAmount),
        vatable: Number(t.vatableSales),
        vatExempt: Number(t.vatExemptSales),
        scDiscount: Number(t.scDiscount),
        vatRemoved: Number(t.scPwdVatRemoved),
        voids: Number(t.voidAmount),
        refunds: Number(t.refundAmount),
        net: Number(t.netSales),
        serviceCharge: Number(t.serviceCharge),
      },
      gt: [Number(stored.oldGrandTotal), Number(stored.newGrandTotal)],
      zCounter: stored.zCounter,
      reset: stored.gtResetCounter,
      events: { till: tillEvents.length, hub: hubEvents.length, cloud: cloudEvents.length },
      printed,
      kicks,
    }),
  );
});
