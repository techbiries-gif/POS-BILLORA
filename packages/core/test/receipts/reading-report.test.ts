import { describe, it, expect } from 'vitest';
import {
  buildInvoice,
  centavos,
  computeXReading,
  computeZReading,
  makeEvent,
  renderText,
  type Invoice,
  type InvoiceTotals,
  type JournalEvent,
  type UnsealedEvent,
} from '../../src/index.js';
import { fixedClock, sampleMaster, sealAll } from '../../src/testing/index.js';
import { readingReportDoc } from '../../src/receipts/reading-report.js';

const c = centavos;
const master = sampleMaster();
const clock = fixedClock('2026-12-05T09:00:00.000+08:00');
let n = 0;
const env = (): Parameters<typeof makeEvent>[2] => ({
  eventId: `ev-${String((n += 1))}`,
  businessId: 'biz-1',
  storeId: 'store-1',
  tillId: 'till-1',
  occurredAt: clock(),
  businessDate: '2026-12-05',
  actorId: 'user-1001',
  training: false,
});
const TO = '2026-12-05T15:59:00.000Z';

const withTotals = (id: string, serialNo: number, gross: number): Invoice => {
  const inv = buildInvoice({
    cart: {
      cartId: id,
      salesCategoryId: 'cat-take-out',
      diners: 1,
      lines: [{ lineId: 'L0', pluId: 'plu-adobo', qty: 1 }],
    },
    master,
    payments: [{ tenderTypeId: 'tender-cash', kind: 'cash', amount: c(gross) }],
    id,
    serialNo,
    businessDate: '2026-12-05',
    issuedAt: '2026-12-05T12:00:00.000+08:00',
    cashierId: 'user-1001',
    training: false,
  });
  const zero = c(0);
  const totals: InvoiceTotals = {
    grossSales: c(gross),
    scPwdVatRemoved: zero,
    scDiscount: zero,
    pwdDiscount: zero,
    serviceCharge: zero,
    serviceChargeVat: zero,
    vatableSales: zero,
    vatAmount: zero,
    vatExemptSales: zero,
    zeroRatedSales: zero,
    totalDue: c(gross),
  };
  return { ...inv, totals };
};
const sale = (inv: Invoice): UnsealedEvent => makeEvent('sale.completed', { invoice: inv }, env());
const init: UnsealedEvent = makeEvent(
  'till.initialized',
  {
    gtCarriedForward: c(29299189660),
    zCounterCarriedForward: 4,
    gtResetCounter: 1,
    nextSerials: { invoice: 1, void: 1, refund: 1, training: 1 },
  },
  env(),
);
const events: JournalEvent[] = sealAll([
  init,
  sale(withTotals('s13-1', 1, 10000000)),
  sale(withTotals('s13-2', 2, 7000000)),
  sale(withTotals('s13-3', 3, 3793800)),
]);
const z = computeZReading(events, { businessDate: '2026-12-05', to: TO });
const x = computeXReading(events, { readingNo: 2, to: TO });

const lines = (r: typeof z | typeof x, w: 42 | 48, reprint = false): string[] =>
  renderText(readingReportDoc(r, master, { reprint }), { width: w });

describe('readingReportDoc', () => {
  it('snapshots the scan-13 Z at 48 and 42 and an X reading', () => {
    expect(lines(z, 48).join('\n')).toMatchSnapshot();
    expect(lines(z, 42).join('\n')).toMatchSnapshot();
    expect(lines(x, 48).join('\n')).toMatchSnapshot();
  });
  it('Z prints the grand totals and both counters', () => {
    const t = lines(z, 48).join('\n');
    expect(t).toContain('Z READING');
    expect(t).toContain('293,199,834.60');
    expect(t).toContain('292,991,896.60');
    expect(t).toContain('Z Counter 5');
    expect(t).toContain('Reset Counter 1');
    expect(t).toContain('Old Grand Total');
    expect(t).toContain('New Grand Total');
    expect(t).toContain('Till Till 1');
    expect(t).toContain('Cash (3)');
    expect(t).toContain('Training transactions');
  });
  it('prints the To line in Manila time for a Z-suffixed instant', () => {
    expect(lines(z, 48).join('\n')).toMatch(/^To 2026-12-05 23:59\s*$/m);
    expect(lines(x, 48).join('\n')).toMatch(/^To 2026-12-05 23:59\s*$/m);
  });
  it('X omits grand total and Z counters', () => {
    const t = lines(x, 48).join('\n');
    expect(t).toContain('X READING');
    expect(t).toContain('X Reading No. 2');
    expect(t).not.toContain('Grand Total');
    expect(t).not.toContain('Z Counter');
    expect(t).not.toContain('Reset Counter');
    expect(t).toContain('VAT on Service Charge');
  });
  it('prints - for absent ranges', () => {
    const t = lines(z, 48).join('\n');
    expect(t).toMatch(/Beg\. Void Slip No\. +-/);
    expect(t).toMatch(/Beg\. SI No\. +\S/);
  });
  it('REPRINT banners only when reprinted', () => {
    expect(lines(z, 48, true).filter((l) => l.includes('REPRINT'))).toHaveLength(2);
    expect(lines(z, 48).join('\n')).not.toContain('REPRINT');
  });
  it('no line exceeds the width', () => {
    for (const w of [42, 48] as const) {
      for (const l of [...lines(z, w), ...lines(x, w)]) expect(l.length).toBeLessThanOrEqual(w);
    }
  });
});
